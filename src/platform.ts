import { withoutApiKeys } from './api-credentials.ts';
// 各个系统不一样的地方集中在这里：怎么起一条命令、怎么连子进程一起杀、命令行工具在 Windows 上怎么找。
// Windows 这部分是照着系统的规则写的，没有在真机上跑过。
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join } from 'node:path';

export const isWin = process.platform === 'win32';

// 用系统的命令解释器执行一整条命令（模板里的跑命令步骤）。单独成组，方便之后连它起的子进程一起杀
export function spawnShell(command: string, opts: SpawnOptions): ChildProcess {
  opts = { ...opts, env: withoutApiKeys(opts.env) };
  if (isWin) {
    // /d 不跑自动运行脚本，/s /c 把后面整串当命令；verbatim 让引号原样交给 cmd
    return spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], { ...opts, windowsVerbatimArguments: true, windowsHide: true });
  }
  return spawn('sh', ['-c', command], { ...opts, detached: true });
}

// 连同它起的所有子进程一起杀掉
export function killTree(child: ChildProcess) {
  if (!child.pid) return;
  if (isWin) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
    return;
  }
  // 自己是组长（detached 起的）就杀整组，否则只能杀它自己
  try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
}

// Windows 上按 PATH 和 PATHEXT 找到命令实际对应的文件（claude.exe、codex.cmd……）。找不到就原样返回
export function resolveOnWindows(cmd: string, env: NodeJS.ProcessEnv = process.env): string {
  const exts = ['', ...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)];
  const explicit = isAbsolute(cmd) || /[\\/]/.test(cmd);
  const dirs = explicit ? [''] : (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  // 从开始菜单启动的进程可能仍然继承安装 CLI 前的 PATH。
  if (!explicit && isWin && env.APPDATA) dirs.push(join(env.APPDATA, 'npm'));
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = dir ? join(dir.replace(/^"(.*)"$/, '$1'), cmd + ext) : cmd + ext;
      // 不带扩展名的同名文件在 Windows 上不能直接执行（npm 会放一个给 sh 用的），跳过
      if ((ext || extname(cmd)) && existsSync(full)) return full;
    }
  }
  return cmd;
}

// 批处理（.cmd、.bat）不能直接起，得经过 cmd.exe，参数要按它的规则转义
const META = /([()\][%!^"`<>&|;, *?])/g;
function escapeArg(arg: string, doubleEscape: boolean): string {
  let a = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1');
  a = `"${a}"`.replace(META, '^$1');
  return doubleEscape ? a.replace(META, '^$1') : a;
}

export const isBatch = (file: string) => /\.(cmd|bat)$/i.test(file);

// 起一个命令行工具（claude、codex）。Windows 上它们常常是 npm 装的 .cmd 包装，要绕一下
export function spawnTool(cmd: string, args: string[], opts: SpawnOptions): ChildProcess {
  opts = { ...opts, env: withoutApiKeys(opts.env) };
  if (!isWin) return spawn(cmd, args, opts);
  const file = resolveOnWindows(cmd);
  if (!isBatch(file)) return spawn(file, args, { ...opts, windowsHide: true });
  // npm 项目内的 shim 还会用 endLocal 后的命令重新解析参数。
  const doubleEscape = /[\\/]node_modules[\\/]\.bin[\\/]/i.test(file);
  const line = ['"%GAVEL_BATCH_ENTRY%"', ...args.map((arg) => escapeArg(arg, doubleEscape))].join(' ');
  // 路径通过变量展开，支持带空格、括号或百分号的安装目录。
  const env = { ...(opts.env ?? process.env), GAVEL_BATCH_ENTRY: file };
  return spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/v:off', '/s', '/c', `"${line}"`], {
    ...opts, env, windowsVerbatimArguments: true, windowsHide: true,
  });
}

// 经过 cmd.exe 的参数里不能有换行（会被截断）。调用方据此决定把长文本改走标准输入
export const argsMustBeSingleLine = (cmd: string) => isWin && isBatch(resolveOnWindows(cmd));

// 等一个子进程跑完，收集它的输出（标准输出和错误输出合在一起，太长只留末尾）。
// 超时就连它起的子进程一起杀掉并立刻返回，退出码记为 124
export function collect(child: ChildProcess, timeoutMs: number, onDone?: () => void): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    let output = '';
    const add = (d: Buffer) => { output = (output + d.toString()).slice(-200_000); };
    child.stdout?.on('data', add);
    child.stderr?.on('data', add);
    let done = false;
    const finish = (r: { code: number; output: string }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      onDone?.();
      resolve(r);
    };
    // 到时间就杀并立刻返回，不等输出管道关闭（孙进程可能还握着）
    const timer = setTimeout(() => {
      killTree(child);
      finish({ code: 124, output: `${output}\n（超过 ${Math.round(timeoutMs / 1000)} 秒，已终止）` });
    }, timeoutMs);
    child.on('error', (e) => finish({ code: 127, output: `${output}\n${e.message}` }));
    child.on('close', (code, signal) => finish({ code: code ?? (signal ? 137 : 1), output }));
  });
}
