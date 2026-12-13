// 从 Finder 启动的应用拿不到终端里的环境变量：读一次登录 shell 的环境补上。
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { commands, callAgent, type CliKind } from '../src/agents.ts';
import { collect, spawnTool } from '../src/platform.ts';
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

function runCli(agent: CliKind, args: string[], timeoutMs = 15000) {
  return collect(spawnTool(commands[agent], args, { stdio: ['ignore', 'pipe', 'pipe'] }), timeoutMs);
}

let codexLogin: Promise<string | undefined> | undefined;

export function loginCodex() {
  codexLogin ??= runCli('codex', ['login'], 5 * 60_000).then(({ code }) => {
    if (code === 0) return undefined;
    if (code === 127) return '未找到 Codex CLI，请先安装或检查命令路径。';
    if (code === 124) return 'Codex 登录超时，请重试。';
    return `Codex 登录未完成（退出码 ${code}），请重试。`;
  }).finally(() => { codexLogin = undefined; });
  return codexLogin;
}

export async function checkEnv(ping: boolean): Promise<EnvCheck[]> {
  const one = async (agent: CliKind): Promise<EnvCheck> => {
    const r: EnvCheck = { agent, path: commands[agent] };
    try {
      const { code, output } = await runCli(agent, ['--version']);
      if (code === 127) {
        r.error = '未找到命令';
        return r;
      }
      if (code !== 0) throw new Error(output.trim() || `命令退出（${code}）`);
      r.version = output.trim();
      if (agent === 'codex') {
        // 看输出说了什么，不看退出码：老版本没有这个子命令时也是退出码 0，只打一行报错
        const text = (await runCli('codex', ['login', 'status'])).output.trim().slice(0, 300);
        if (/not logged in|logged out|未登录/i.test(text)) {
          r.error = text;
          return r;
        }
        r.loginStatus = /logged in/i.test(text) ? text : '无法确认登录状态，可点「测试登录」确认';
      }
      if (ping) {
        const res = await callAgent({ agent, cwd: homedir(), access: 'none', prompt: '只回复两个字：在线' });
        r.ping = res.text.trim().slice(0, 50);
      }
    } catch (e) {
      r.error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    }
    return r;
  };
  return Promise.all([one('claude'), one('codex'), one('gemini')]);
}
