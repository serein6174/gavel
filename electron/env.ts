// 从 Finder 启动的应用拿不到终端里的环境变量：读一次登录 shell 的环境补上。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { commands, callAgent, type CliKind } from '../src/agents.ts';
import type { EnvCheck } from '../src/view.ts';

const exec = promisify(execFile);

export async function loadLoginEnv() {
  // Windows 上从开始菜单启动的应用本来就带着完整的环境变量
  if (process.platform === 'win32') return;
  try {
    const sh = process.env.SHELL || '/bin/zsh';
    const { stdout } = await exec(sh, ['-ilc', 'env -0'], { timeout: 8000, maxBuffer: 4 * 1024 * 1024 });
    for (const kv of stdout.split('\0')) {
      const i = kv.indexOf('=');
      if (i <= 0) continue;
      const k = kv.slice(0, i);
      // PATH 以登录 shell 为准，其余只补缺
      if (k === 'PATH' || process.env[k] === undefined) process.env[k] = kv.slice(i + 1);
    }
  } catch {
    // 读不到就用兜底路径
    process.env.PATH = `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? '/usr/bin:/bin'}`;
  }
}

export async function checkEnv(ping: boolean): Promise<EnvCheck[]> {
  const one = async (agent: CliKind): Promise<EnvCheck> => {
    const r: EnvCheck = { agent, path: commands[agent] };
    try {
      const { stdout } = await exec(commands[agent], ['--version'], { timeout: 15000 });
      r.version = stdout.trim();
      if (ping) {
        const res = await callAgent({ agent, cwd: process.env.HOME ?? '/', access: 'none', prompt: '只回复两个字：在线' });
        r.ping = res.text.trim().slice(0, 50);
      }
    } catch (e: any) {
      r.error = e?.code === 'ENOENT' ? `未找到命令${agent === 'gemini' ? '。不使用 gemini 可忽略；安装：npm install -g @google/gemini-cli' : ''}` : (e?.message ?? String(e)).slice(0, 300);
    }
    return r;
  };
  return Promise.all([one('claude'), one('codex'), one('gemini')]);
}
