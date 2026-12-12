// 在沙箱里执行一条命令：借用 codex 命令行自带的沙箱（不经过任何模型，不需要登录，不花钱）。
// 沙箱里只能写当前目录和临时目录，不能联网；读不受限制。
// macOS 和 Linux 上可用；Windows 上 codex 的沙箱还不成熟，这里当作没有。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { commands, onKillAll } from './agents.ts';
import { collect, isWin, killTree, spawnTool } from './platform.ts';
import type { ChildProcess } from 'node:child_process';

const running = new Set<ChildProcess>();
onKillAll(() => { for (const c of running) killTree(c); });

let cached: Promise<boolean> | undefined;

// 这台机器上有没有能用的沙箱。GAVEL_NO_SANDBOX=1 可以强制当作没有（测试用，也给信不过沙箱的人用）
export function sandboxAvailable(): Promise<boolean> {
  if (process.env.GAVEL_NO_SANDBOX || isWin) return Promise.resolve(false);
  return (cached ??= promisify(execFile)(commands.codex, ['sandbox', '--help'], { timeout: 15000 }).then(
    ({ stdout }) => /sandbox/i.test(stdout),
    () => false,
  ));
}

// 在沙箱里跑一条命令。调用前先用 sandboxAvailable 确认
export function runSandboxed(cwd: string, command: string, timeoutMs: number): Promise<{ code: number; output: string }> {
  const child = spawnTool(commands.codex, ['sandbox', '-c', 'sandbox_mode="workspace-write"', '--', 'sh', '-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  running.add(child);
  return collect(child, timeoutMs, () => running.delete(child));
}
