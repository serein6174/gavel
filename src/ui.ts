import { withoutApiKeys } from './api-credentials.ts';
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

// 两头都是终端才用方向键选择、原地刷新；被管道或重定向时退回逐行问答
export const tty = !!process.stdin.isTTY && !!process.stdout.isTTY;

// 字符串在终端里占几格（中日韩文字和全角符号占两格）
export const width = (s: string) => [...s.replace(/\x1b\[[0-9;]*m/g, '')].reduce((n, ch) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1), 0);
// 截到最多占 max 格
export function clip(s: string, max: number): string {
  let out = '';
  let n = 0;
  for (const ch of s) { const w = width(ch); if (n + w > max - 1) return out + '…'; out += ch; n += w; }
  return out;
}

// 终端里读一行：用系统自带的行编辑（中文、左右移动、删除都正常）
async function line(prompt: string): Promise<string> {
  const one = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try { return await one.question(prompt); } finally { one.close(); }
}

// 终端里的输入：回车提交；一行末尾写 \ 再回车是换行接着写
export async function input(q: string, hint = '回车提交，行末加 \\ 换行'): Promise<string> {
  if (!tty) return askMultiline(q);
  console.log(c.bold(q) + c.dim(`  ${hint}`));
  const lines: string[] = [];
  for (;;) {
    const l = await line(c.teal('› '));
    if (l.endsWith('\\')) { lines.push(l.slice(0, -1)); continue; }
    lines.push(l);
    return lines.join('\n').trim();
  }
}

// 按键读取：方向键选择用。Ctrl+C 照常中断
function keys(onKey: (k: string) => boolean | void): Promise<void> {
  return new Promise((done) => {
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    const on = (d: Buffer) => {
      // 按得快或者粘贴时，几个键会一起到：拆开一个个处理
      for (const k of d.toString().match(/\x1b\[[0-9;]*[A-Za-z~]|[\s\S]/g) ?? []) {
        if (k === '\x03') { stop(); process.kill(process.pid, 'SIGINT'); return; }
        if (onKey(k)) { stop(); done(); return; }
      }
    };
    const stop = () => { stdin.off('data', on); stdin.setRawMode(false); stdin.pause(); };
    stdin.on('data', on);
  });
}

// 方向键选一项；每一项的字母键仍然可以直接按。不是终端时退回打字母
export async function select(prompt: string, options: Option[]): Promise<string> {
  if (!tty) return choose(prompt, options);
  let i = 0;
  const cols = (process.stdout.columns || 80) - 8;
  const draw = (first = false) => {
    if (!first) process.stdout.write(`\x1b[${options.length}A`);
    for (const [k, o] of options.entries()) {
      // 一项只占一行：太长的截掉，不然重画时行数对不上
      const label = width(o.label) > cols ? clip(o.label.replace(/\x1b\[[0-9;]*m/g, ''), cols) : o.label;
      process.stdout.write(`\x1b[2K${k === i ? c.teal('❯ ') + c.bold(label) : `  ${label}`}${o.key.length === 1 ? c.dim(`  ${o.key}`) : ''}\n`);
    }
  };
  console.log('\n' + c.bold(prompt) + c.dim('  ↑↓ 选择 · 回车确认'));
  draw(true);
  await keys((k) => {
    if (k === '\x1b[A') i = (i - 1 + options.length) % options.length;
    else if (k === '\x1b[B') i = (i + 1) % options.length;
    else if (k === '\r' || k === '\n') return true;
    else { const hit = options.findIndex((o) => o.key === k.toLowerCase()); if (hit < 0) return; i = hit; draw(); return true; }
    draw();
  });
  return options[i].key;
}

// 勾选若干项：空格勾选，回车确认，默认全选。不是终端时全部带上
export async function multiSelect(prompt: string, items: string[]): Promise<string[]> {
  if (!tty || !items.length) return items;
  const on = items.map(() => true);
  let i = 0;
  const cols = (process.stdout.columns || 80) - 8;
  const draw = (first = false) => {
    if (!first) process.stdout.write(`\x1b[${items.length}A`);
    for (const [k, t] of items.entries()) process.stdout.write(`\x1b[2K${k === i ? c.teal('❯') : ' '} ${on[k] ? c.green('◉') : '○'} ${clip(t.replace(/\s+/g, ' '), cols)}\n`);
  };
  console.log('\n' + c.bold(prompt) + c.dim('  ↑↓ 移动 · 空格勾选 · 回车确认'));
  draw(true);
  await keys((k) => {
    if (k === '\x1b[A') i = (i - 1 + items.length) % items.length;
    else if (k === '\x1b[B') i = (i + 1) % items.length;
    else if (k === ' ') on[i] = !on[i];
    else if (k === '\r' || k === '\n') return true;
    draw();
  });
  return items.filter((_t, k) => on[k]);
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
  spawnSync(cmd, args, { stdio: 'inherit', shell: false, env: withoutApiKeys() });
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
