// 终端拍板台：M0 阶段的全部交互都在这里，M1 换成桌面界面。
import { createInterface, type Interface } from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// 自己维护行队列：管道输入时 readline 会在没有提问时吐行，用 question() 会丢
let rl: Interface | undefined;
const queue: string[] = [];
let waiter: ((l: string | null) => void) | undefined;
let closed = false;
function getRl() {
  if (rl) return rl;
  rl = createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (l) => { if (waiter) { const w = waiter; waiter = undefined; w(l); } else queue.push(l); });
  rl.on('close', () => { closed = true; waiter?.(null); });
  return rl;
}
function closeRl() { rl?.close(); rl = undefined; closed = false; }

async function nextLine(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  getRl();
  if (queue.length) return queue.shift()!;
  if (closed) throw new Error('输入已结束');
  const l = await new Promise<string | null>((r) => { waiter = r; });
  if (l === null) throw new Error('输入已结束');
  return l;
}

export const c = {
  teal: (s: string) => `\x1b[36m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
};

export function title(s: string) {
  console.log('\n' + c.teal('━'.repeat(60)));
  console.log(c.bold(c.teal(s)));
  console.log(c.teal('━'.repeat(60)));
}

export async function ask(q: string): Promise<string> {
  return (await nextLine(c.bold(q) + ' ')).trim();
}

// 多行输入：空行结束
export async function askMultiline(q: string): Promise<string> {
  console.log(c.bold(q) + c.dim('（空行结束）'));
  const lines: string[] = [];
  for (;;) {
    const l = await nextLine('> ');
    if (!l.trim()) break;
    lines.push(l);
  }
  return lines.join('\n');
}

export interface Option { key: string; label: string }

export async function choose(prompt: string, options: Option[]): Promise<string> {
  for (;;) {
    console.log('\n' + c.bold(prompt));
    for (const o of options) console.log(`  ${c.teal(`[${o.key}]`)} ${o.label}`);
    const k = (await ask('选择:')).toLowerCase();
    if (options.some((o) => o.key === k)) return k;
    console.log(c.red('无效选项'));
  }
}

function runInteractive(cmd: string, args: string[]) {
  closeRl();
  spawnSync(cmd, args, { stdio: 'inherit', shell: false });
}

export function editFile(path: string) {
  const ed = process.env.VISUAL ?? process.env.EDITOR ?? (process.platform === 'win32' ? 'notepad' : 'vim');
  const [cmd, ...rest] = ed.split(' ');
  runInteractive(cmd, [...rest, path]);
}

export function page(path: string) {
  // Windows 没有 less：直接打印出来
  if (process.platform === 'win32') { console.log(readFileSync(path, 'utf8')); return; }
  runInteractive('less', ['-R', path]);
}
