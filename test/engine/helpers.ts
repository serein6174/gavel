import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const here = import.meta.dirname;

// 临时 git 仓库：一个文件、一次提交
export function makeRepo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gavel-test-repo-')));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'README.md'), '# 测试仓库\n');
  git('add', '-A');
  git('-c', 'user.name=test', '-c', 'user.email=test@localhost', 'commit', '-q', '-m', 'init');
  return dir;
}

// 给当前场景拷一份假模型脚本并启用，返回脚本路径（调用记录写在它旁边）
export function useFake(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'gavel-test-fake-'));
  const script = join(dir, `${name}.json`);
  copyFileSync(join(here, 'fake', `${name}.json`), script);
  process.env.GAVEL_FAKE_AGENTS = script;
  return script;
}

export interface FakeResponse { when: string; text?: string; structured?: any; writes?: Record<string, string>; times?: number; fail?: string }

// 在默认脚本的基础上改几条响应，写成一份新脚本并启用
export function useFakeWith(edit: (responses: FakeResponse[]) => FakeResponse[]): string {
  const base: FakeResponse[] = JSON.parse(readFileSync(join(here, 'fake', 'default.json'), 'utf8')).responses;
  const dir = mkdtempSync(join(tmpdir(), 'gavel-test-fake-'));
  const script = join(dir, 'custom.json');
  writeFileSync(script, JSON.stringify({ responses: edit(base) }));
  process.env.GAVEL_FAKE_AGENTS = script;
  return script;
}

export interface Call { agent: string; access: string; cwd: string; system: string; prompt: string; resume: string | null; hasSchema: boolean }

export function readCalls(script: string): Call[] {
  const f = `${script}.calls.jsonl`;
  if (!existsSync(f)) return [];
  const calls: Call[] = readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  // 并行发出的调用（提示词完全相同的相邻几条）先后顺序不固定，按模型名排好
  for (let i = 0; i < calls.length; ) {
    let j = i + 1;
    while (j < calls.length && calls[j].system === calls[i].system && calls[j].prompt === calls[i].prompt && calls[j].resume === null && calls[i].resume === null) j++;
    calls.splice(i, j - i, ...calls.slice(i, j).sort((a, b) => a.agent.localeCompare(b.agent)));
    i = j;
  }
  return calls;
}

// 把每次运行都不一样的内容（路径、运行编号、提交号、时间）换成占位符，方便和基线比较
export function normalize<T>(obj: T, ctx: { repo: string; runId: string; worktree?: string; extra?: [string | RegExp, string][] }): T {
  let s = JSON.stringify(obj);
  const rep = (from: string, to: string) => { if (from) s = s.replaceAll(JSON.stringify(from).slice(1, -1), to); };
  if (ctx.worktree) rep(ctx.worktree, '<WORKTREE>');
  rep(process.env.GAVEL_HOME!, '<HOME>');
  rep(ctx.repo, '<REPO>');
  rep(ctx.runId, '<RUN>');
  for (const [from, to] of ctx.extra ?? []) s = typeof from === 'string' ? s.replaceAll(from, to) : s.replace(from, to);
  s = s.replace(/\b[0-9a-f]{40}\b/g, '<SHA>').replace(/\b[0-9a-f]{7,8}\b(?=[^"]*\.\.)/g, '<SHA7>');
  return JSON.parse(s);
}

// 读基线；不存在时把实际结果写出来并报错，提示人工检查后重跑
export function golden(name: string, actual: unknown): unknown {
  const f = join(here, 'golden', `${name}.json`);
  if (!existsSync(f)) {
    writeFileSync(f, JSON.stringify(actual, null, 2) + '\n');
    throw new Error(`已生成基线 ${f}，请人工检查后重跑`);
  }
  return JSON.parse(readFileSync(f, 'utf8'));
}
