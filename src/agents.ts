// 模型适配器：把 claude / codex 命令行统一成一次调用、一个结果。
import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { callApi } from './api-agent.ts';
import { callFake } from './fake-agent.ts';
import { browserBridge, closeBrowser } from './browser-tools.ts';
import { modelInfo, type CliName } from './models.ts';
import { noteClaudeRateLimit } from './quota.ts';
import { HOME } from './store.ts';
import { argsMustBeSingleLine, isWin, killTree, spawnTool } from './platform.ts';

// 三个命令行代理；设置里登记的接口模型也按名字传进来
export type CliKind = CliName;
export type AgentKind = CliKind | (string & {});
// none：不给工具；read：只读仓库；write：可读写、可执行命令（只在独立工作区里用）
export type Access = 'none' | 'read' | 'write';

export type AgentEventKind = 'tool' | 'cmd' | 'file' | 'text' | 'status' | 'preview';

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
  // 可以用浏览器工具（用户勾选了真实环境验收）：给的是这次调用的会话名，页面状态在几次工具调用之间保留
  browser?: string;
}

export interface AgentResult {
  text: string;
  reportedModel?: string;
  structured?: any;
  sessionId?: string;
  costUsd?: number;
  // 接口模型没有价格、服务商也没报花费：这次的花费没算进去
  unpriced?: boolean;
}

// 命令路径可在设置里改（从 Finder 启动的应用找不到 PATH 里的命令）
export const commands: Record<CliKind, string> = { claude: 'claude', codex: 'codex', gemini: 'gemini' };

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

// 工具服务连回 Gavel 要用的环境变量
const bridgeEnv = (b: { url: string; token: string; node?: { env: Record<string, string> } }, c: AgentCall) => ({ ...b.node?.env, GAVEL_BRIDGE_URL: b.url, GAVEL_BRIDGE_TOKEN: b.token, GAVEL_BRIDGE_SESSION: c.browser!, GAVEL_BRIDGE_CWD: c.cwd });

export async function callAgent(c: AgentCall): Promise<AgentResult> {
  // 用过浏览器的调用，结束时把它开的页面关掉
  if (c.browser) return callAgentInner(c).finally(() => closeBrowser(c.browser!));
  return callAgentInner(c);
}

async function callAgentInner(c: AgentCall): Promise<AgentResult> {
  if (process.env.GAVEL_FAKE_AGENTS) return callFake(c);
  const m = modelInfo(c.agent);
  // 命令行代理：「claude/opus」这样的名字是同一个命令行换了模型
  if (m?.cli) {
    const call = { ...c, model: c.model ?? m.model };
    return m.cli === 'claude' ? callClaude(call) : m.cli === 'codex' ? callCodex(call) : callGemini(call);
  }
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
    p.on('error', (e: any) => reject(e?.code === 'ENOENT' ? new Error(`找不到 ${cmd} 命令：请先安装并登录，或在设置中填写它的路径`) : e));
    p.on('close', (code) => {
      running.delete(p);
      if (buf.trim()) onLine(buf.trim());
      log?.end();
      resolve({ code: code ?? 1, stderr });
    });
    p.stdin!.end(stdin);
  });
}

// claude 续接会话时，total_cost_usd 报的是整个会话到目前为止的累计，不是这一次调用的。
// 所以记下每个会话上次报到多少，这一次只算差额；否则每续接一次，前面的花费就被重复算一遍
const sessionCostFile = join(HOME, 'session-costs.json');
let sessionCosts: Record<string, number> | undefined;
async function costOfCall(sessionId: string | undefined, resumed: boolean, total: unknown): Promise<number | undefined> {
  if (typeof total !== 'number') return undefined;
  if (!sessionId) return total;
  if (!sessionCosts) { try { sessionCosts = JSON.parse(await readFile(sessionCostFile, 'utf8')); } catch { sessionCosts = {}; } }
  const before = sessionCosts![sessionId];
  // 续接了一个没记过的会话（这个修正之前开的）：前面花了多少不知道，这一次不计，免得把整段累计再算一遍
  // 报的数比上次还小：说明这个版本的 claude 报的是单次花费，原样用
  const cost = !resumed ? total : before === undefined ? 0 : total >= before ? total - before : total;
  sessionCosts![sessionId] = resumed && before !== undefined && total < before ? before + total : total;
  const keep = Object.entries(sessionCosts!).slice(-500);
  sessionCosts = Object.fromEntries(keep);
  await mkdir(HOME, { recursive: true }).then(() => writeFile(sessionCostFile, JSON.stringify(sessionCosts))).catch(() => {});
  return cost;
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
  // 浏览器工具：挂上 Gavel 的本地工具服务。只用这一个，不带用户自己配的；只读步骤里要单独放行
  const bridge = c.browser ? browserBridge() : undefined;
  if (bridge) {
    args.push('--mcp-config', JSON.stringify({ mcpServers: { gavel: { command: bridge.node?.command ?? 'node', args: [bridge.server], env: bridgeEnv(bridge, c) } } }), '--strict-mcp-config');
    if (c.access !== 'write') args.push('--allowedTools', 'mcp__gavel__*');
  }

  let result: any;
  let sessionId: string | undefined;
  let reportedModel: string | undefined;
  const { code, stderr } = await runLines(commands.claude, args, c.cwd, prompt, c.logFile, (line) => {
    let ev: any;
    try { ev = JSON.parse(line); } catch { return; }
    if (ev.session_id) sessionId = ev.session_id;
    if (ev.type === 'system' && ev.subtype === 'init' && typeof ev.model === 'string') reportedModel = ev.model;
    if (ev.type === 'assistant') {
      if (typeof ev.message?.model === 'string' && !ev.message.model.startsWith('<')) reportedModel = ev.message.model;
      for (const b of ev.message?.content ?? []) {
        if (b.type === 'tool_use' && b.name !== 'StructuredOutput') c.onEvent?.('tool', `${b.name} ${short(rel(b.input?.file_path ?? b.input?.pattern ?? b.input?.command ?? b.input), 80)}`);
        else if (b.type === 'text' && b.text.trim()) c.onEvent?.('text', short(b.text, 300));
      }
    } else if (ev.type === 'rate_limit_event') noteClaudeRateLimit(ev.rate_limit_info);
    else if (ev.type === 'result') result = ev;
  });
  if (!result) throw new Error(`claude 异常退出（${code}）：${short(stderr, 500)}`);
  if (result.is_error) throw new Error(`claude 报错：${short(result.result, 500)}`);
  return { text: result.result ?? '', structured: result.structured_output, sessionId, reportedModel, costUsd: await costOfCall(sessionId, !!c.resume, result.total_cost_usd) };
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
    // 浏览器工具。codex 无界面模式下默认拒绝没声明只读的工具，所以明确写成放行；服务起不来就报错，别悄悄缺席
    const bridge = c.browser ? browserBridge() : undefined;
    if (bridge) {
      args.push('-c', `mcp_servers.gavel.command=${JSON.stringify(bridge.node?.command ?? 'node')}`, '-c', `mcp_servers.gavel.args=[${JSON.stringify(bridge.server)}]`, '-c', 'mcp_servers.gavel.default_tools_approval_mode="approve"', '-c', 'mcp_servers.gavel.required=true');
      for (const [k, v] of Object.entries(bridgeEnv(bridge, c))) args.push('-c', `mcp_servers.gavel.env.${k}=${JSON.stringify(v)}`);
    }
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
        else if (ev.type === 'item.started' && it.type === 'mcp_tool_call') c.onEvent?.('tool', `${it.tool} ${short(it.arguments?.path ?? it.arguments?.selector ?? it.arguments?.script ?? '', 60)}`);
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

// 从回复里取出 JSON：gemini 没有结构化输出，只能在提示词里要求，再从文字里找
function parseJsonReply(text: string): any {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
  for (const t of [text, fenced, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)]) {
    if (!t?.trim()) continue;
    try { return JSON.parse(t); } catch { /* 换下一种取法 */ }
  }
  throw new Error(`gemini 输出不是合法 JSON：${short(text, 300)}`);
}

// 按 gemini 命令行官方文档的无界面用法写的（-o stream-json），没有在装了 gemini 的机器上实测过
async function callGemini(c: AgentCall): Promise<AgentResult> {
  // default 档在无界面模式下等于只读：要确认的工具（写文件、跑命令）一律被拒绝。没有「完全不给工具」的开关
  const args = ['-o', 'stream-json', '--skip-trust', '--approval-mode', c.access === 'write' ? 'yolo' : 'default'];
  if (c.model) args.push('-m', c.model);
  if (c.resume) args.push('-r', c.resume);
  // 系统提示词只能整份替换、不能追加，所以和正文一起给；结构化输出也只能在正文里要求
  const parts = [c.system && !c.resume ? `${c.system}\n\n---\n\n` : '', c.prompt];
  if (c.schema) parts.push(`\n\n最终回复只输出一个 JSON 对象，不要任何其他文字，也不要代码块标记。它必须符合这个 JSON Schema：\n${JSON.stringify(c.schema)}`);

  let sessionId = c.resume;
  let text = '';
  let done: any;
  let reportedModel: string | undefined;
  let failure: string | undefined;
  const { code, stderr } = await runLines(commands.gemini, args, c.cwd, parts.join(''), c.logFile, (line) => {
    let ev: any;
    try { ev = JSON.parse(line); } catch { return; }
    if (ev.type === 'init') {
      sessionId = ev.session_id ?? sessionId;
      if (typeof ev.model === 'string') reportedModel = ev.model;
    }
    else if (ev.type === 'message' && ev.role === 'assistant') text = ev.delta ? text + (ev.content ?? '') : (ev.content ?? '');
    else if (ev.type === 'tool_use') {
      // 调工具之前说的话是过程，不算最终回复
      if (text.trim()) c.onEvent?.('text', short(text, 300));
      text = '';
      const p = ev.parameters ?? {};
      c.onEvent?.(ev.tool_name === 'run_shell_command' ? 'cmd' : 'tool', ev.tool_name === 'run_shell_command' ? short(p.command, 80) : `${ev.tool_name} ${short(p.file_path ?? p.path ?? p.pattern ?? p, 80)}`);
    } else if (ev.type === 'error' && ev.severity === 'error') failure = short(ev.message, 500);
    else if (ev.type === 'result') done = ev;
  });
  if (done?.status === 'error') throw new Error(`gemini 报错：${short(done.error?.message ?? failure ?? '', 500)}`);
  if (!done) throw new Error(code === 41 ? 'gemini 还没有登录：请先在终端里运行一次 gemini 并完成登录' : `gemini 异常退出（${code}）：${short(failure ?? stderr, 500)}`);
  return { text, structured: c.schema ? parseJsonReply(text) : undefined, sessionId, reportedModel };
}
