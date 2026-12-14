import { withoutApiKeys } from './api-credentials.ts';
// 在沙箱里执行一条命令：借用 codex 命令行自带的沙箱（不经过任何模型，不需要登录，不花钱）。
// 沙箱里只能写当前目录和临时目录，不能联网；读不受限制。
// Windows 通过 Codex 的原生沙箱和内置工作区权限配置执行。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { commands, onKillAll } from './agents.ts';
import { collect, isWin, killTree, spawnTool } from './platform.ts';
import type { ChildProcess } from 'node:child_process';

const running = new Set<ChildProcess>();
onKillAll(() => { for (const c of running) killTree(c); });

let cached: Promise<boolean> | undefined;
// Windows 上按「codex 命令 + 工作目录」记住试跑结果：成功的一直有效，失败的过一阵再试（中途装好、修好也能恢复）
const probes = new Map<string, { at: number; ok: Promise<boolean> }>();
const RETRY_MS = 10 * 60_000;

const windowsProfile = ['sandbox', '--include-managed-config', '--permission-profile', ':workspace', '--'];
const marker = 'GAVEL_WINDOWS_SANDBOX_OK';

function runCodexSandbox(cwd: string, args: string[], timeoutMs: number) {
  const child = spawnTool(commands.codex, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: !isWin });
  running.add(child);
  return collect(child, timeoutMs, () => running.delete(child));
}

// 这台机器上有没有能用的沙箱。GAVEL_NO_SANDBOX=1 可以强制当作没有（测试用，也给信不过沙箱的人用）
export function sandboxAvailable(cwd = process.cwd()): Promise<boolean> {
  if (process.env.GAVEL_NO_SANDBOX) return Promise.resolve(false);
  if (isWin) {
    // 在实际工作目录里启动与执行时相同的沙箱。CLI 存在或支持 --help 都不足以证明它能启动。
    const key = `${commands.codex}\0${cwd}`;
    const hit = probes.get(key);
    if (hit && Date.now() - hit.at < RETRY_MS) return hit.ok;
    const entry = {
      at: Date.now(),
      ok: runSandboxed(cwd, `Write-Output '${marker}'`, 10_000).then(
        ({ code, output }) => code === 0 && output.split(/\r?\n/).some((line) => line.trim() === marker),
        () => false,
      ),
    };
    entry.ok.then((ok) => { if (ok) entry.at = Infinity; });
    probes.set(key, entry);
    return entry.ok;
  }
  return (cached ??= promisify(execFile)(commands.codex, ['sandbox', '--help'], { timeout: 15000, env: withoutApiKeys() }).then(
    ({ stdout }) => /sandbox/i.test(stdout),
    () => false,
  ));
}

// 在沙箱里跑一条命令。调用前先用 sandboxAvailable 确认
export async function runSandboxed(cwd: string, command: string, timeoutMs: number): Promise<{ code: number; output: string }> {
  if (isWin) {
    // npm 的 .cmd 包装会经过 cmd.exe。把 PowerShell 脚本编码为单个参数以保留引号、换行和非 ASCII 字符。
    const script = `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n$ErrorActionPreference = 'Stop'\n& {\n${command}\n}\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }\nexit $LASTEXITCODE`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    return runCodexSandbox(cwd, [...windowsProfile, 'powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], timeoutMs);
  }
  return runCodexSandbox(cwd, ['sandbox', '-c', 'sandbox_mode="workspace-write"', '--', 'sh', '-c', command], timeoutMs);
}
