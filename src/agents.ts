// 模型适配器：把 claude / codex 命令行统一成一次调用、一个结果。
import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { callApi } from './api-agent.ts';
import { callFake } from './fake-agent.ts';
import { modelInfo } from './models.ts';
import { argsMustBeSingleLine, isWin, killTree, spawnTool } from './platform.ts';

// 两个命令行代理；设置里登记的接口模型也按名字传进来
export type CliKind = 'claude' | 'codex';
export type AgentKind = CliKind | (string & {});
// none：不给工具；read：只读仓库；write：可读写、可执行命令（只在独立工作区里用）
export type Access = 'none' | 'read' | 'write';

export type AgentEventKind = 'tool' | 'cmd' | 'file' | 'text';

export interface AgentCall {
  agent: AgentKind;
  cwd: string;
  prompt: string;
  system?: string;
  access: Access;
  schema?: object;
  resume?: string;
  model?: string;
  logFile?: string;
  onEvent?: (kind: AgentEventKind, text: string) => void;
  // 以下只对走接口的模型有用（命令行代理自带这些能力）：
  // 替模型执行一条命令。怎么执行（沙箱里跑，还是先问用户）由调用方决定；不给就是不让它跑命令
  runCommand?: (command: string, timeoutSec?: number) => Promise<string>;
  // 给模型看的一句话：命令是在什么条件下执行的
  runCommandNote?: string;
  // 能跑命令但不许改文件（复核）
  noFileWrites?: boolean;
}

export interface AgentResult {
  text: string;
  structured?: any;
  sessionId?: string;
  costUsd?: number;
}

// 命令路径可在设置里改（从 Finder 启动的应用找不到 PATH 里的命令）
export const commands: Record<CliKind, string> = { claude: 'claude', codex: 'codex' };

const running = new Set<ChildProcess>();
const aborts = new Set<AbortController>();
// 别处起的子进程（如模板里的命令）在这里登记怎么杀
const killers = new Set<() => void>();
export const onKillAll = (fn: () => void) => { killers.add(fn); };
export function killAll() {
  // Windows 上命令行工具外面常包着一层 cmd，只杀外层里面的还在跑，所以整棵树一起杀
  for (const p of running) isWin ? killTree(p) : p.kill('SIGTERM');
  for (const a of aborts) a.abort();
  for (const k of killers) k();
}

export async function callAgent(c: AgentCall): Promise<AgentResult> {
  if (process.env.GAVEL_FAKE_AGENTS) return callFake(c);
  if (c.agent === 'claude') return callClaude(c);
  if (c.agent === 'codex') return callCodex(c);
  const m = modelInfo(c.agent);
  if (!m?.api) throw new Error(`不认识的模型 ${c.agent}。走接口的模型要先在设置文件的 apiModels 里登记`);
  const abort = new AbortController();
  aborts.add(abort);
  return callApi(c, m.api, abort.signal).finally(() => aborts.delete(abort));
}

function short(s: unknown, n = 100): string {
  const t = (typeof s === 'string' ? s : JSON.stringify(s) ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

// 启动子进程，逐行回调 stdout，原始输出同时写日志
function runLines(cmd: string, args: string[], cwd: string, stdin: string, logFile: string | undefined, onLine: (line: string) => void): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawnTool(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    running.add(p);
    const log = logFile ? createWriteStream(logFile, { flags: 'a' }) : undefined;
    let buf = '';
    let stderr = '';
    p.stdout!.on('data', (d: Buffer) => {
      log?.write(d);
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) onLine(line);
      }
    });
    p.stderr!.on('data', (d: Buffer) => { stderr += d.toString(); });
    p.on('error', reject);
    p.on('close', (code) => {
      running.delete(p);
      if (buf.trim()) onLine(buf.trim());
      log?.end();
      resolve({ code: code ?? 1, stderr });
    });
    p.stdin!.end(stdin);
  });
}

async function callClaude(c: AgentCall): Promise<AgentResult> {
  const rel = (x: unknown) => (typeof x === 'string' ? x.split(c.cwd + sep).join('') : x);
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  // Windows 上 claude 如果是 .cmd 包装，参数里不能带换行：系统提示词改成和正文一起从标准输入给
  const inline = argsMustBeSingleLine(commands.claude);
  const prompt = inline && c.system && !c.resume ? `${c.system}\n\n---\n\n${c.prompt}` : c.prompt;
  if (c.access === 'none') args.push('--tools', '');
  else if (c.access === 'read') args.push('--tools', 'Read,Grep,Glob');
  else args.push('--dangerously-skip-permissions');
  if (c.system && !inline) args.push('--append-system-prompt', c.system);
  if (c.schema) args.push('--json-schema', JSON.stringify(c.schema));
  if (c.resume) args.push('--resume', c.resume);
  if (c.model) args.push('--model', c.model);

  let result: any;
  let sessionId: string | undefined;
  const { code, stderr } = await runLines(commands.claude, args, c.cwd, prompt, c.logFile, (line) => {
    let ev: any;
    try { ev = JSON.parse(line); } catch { return; }
    if (ev.session_id) sessionId = ev.session_id;
    if (ev.type === 'assistant') {
      for (const b of ev.message?.content ?? []) {
        if (b.type === 'tool_use' && b.name !== 'StructuredOutput') c.onEvent?.('tool', `${b.name} ${short(rel(b.input?.file_path ?? b.input?.pattern ?? b.input?.command ?? b.input), 80)}`);
        else if (b.type === 'text' && b.text.trim()) c.onEvent?.('text', short(b.text, 300));
      }
    } else if (ev.type === 'result') result = ev;
  });
  if (!result) throw new Error(`claude 异常退出（${code}）：${short(stderr, 500)}`);
  if (result.is_error) throw new Error(`claude 报错：${short(result.result, 500)}`);
  return { text: result.result ?? '', structured: result.structured_output, sessionId, costUsd: result.total_cost_usd };
}

async function callCodex(c: AgentCall): Promise<AgentResult> {
  const tmp = await mkdtemp(join(tmpdir(), 'gavel-codex-'));
  try {
    const out = join(tmp, 'last.txt');
    const sandbox = c.access === 'write' ? 'workspace-write' : 'read-only';
    // resume 子命令不接受 -s / -C，统一用 -c 和进程 cwd
    const args = ['exec'];
    if (c.resume) args.push('resume', c.resume);
    args.push('--json', '--skip-git-repo-check', '-c', `sandbox_mode="${sandbox}"`, '-o', out);
    if (c.schema) {
      const sf = join(tmp, 'schema.json');
      await writeFile(sf, JSON.stringify(c.schema));
      args.push('--output-schema', sf);
    }
    if (c.model) args.push('-m', c.model);
    args.push('-');
    const prompt = c.system && !c.resume ? `${c.system}\n\n---\n\n${c.prompt}` : c.prompt;

    let sessionId = c.resume;
    let failure: string | undefined;
    const { code, stderr } = await runLines(commands.codex, args, c.cwd, prompt, c.logFile, (line) => {
      let ev: any;
      try { ev = JSON.parse(line); } catch { return; }
      if (ev.type === 'thread.started') sessionId = ev.thread_id;
      else if (ev.type === 'item.completed' || ev.type === 'item.started') {
        const it = ev.item ?? {};
        if (ev.type === 'item.started' && it.type === 'command_execution') c.onEvent?.('cmd', short(it.command, 80));
        else if (ev.type === 'item.completed' && it.type === 'agent_message') c.onEvent?.('text', short(it.text, 300));
        else if (ev.type === 'item.completed' && it.type === 'file_change') c.onEvent?.('file', `${short(it.changes?.map((x: any) => x.path).join(', '), 80)}`);
      } else if (ev.type === 'turn.failed' || ev.type === 'error') failure = short(ev.error?.message ?? ev.message ?? ev, 500);
    });
    if (failure) throw new Error(`codex 报错：${failure}`);
    let text: string;
    try { text = await readFile(out, 'utf8'); } catch { throw new Error(`codex 异常退出（${code}）：${short(stderr, 500)}`); }
    let structured;
    if (c.schema) {
      try { structured = JSON.parse(text); } catch { throw new Error(`codex 输出不是合法 JSON：${short(text, 300)}`); }
    }
    return { text, structured, sessionId };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
