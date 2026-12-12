// 数据目录和运行编号。运行状态本身见 state.ts。
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// 数据目录 ~/.gavel；改名前的 ~/.paiban 还在、新目录还没建时继续用旧目录，避免打断进行中的运行
const LEGACY_HOME = join(homedir(), '.paiban');
const DEFAULT_HOME = join(homedir(), '.gavel');
export const HOME = process.env.GAVEL_HOME ?? (!existsSync(DEFAULT_HOME) && existsSync(LEGACY_HOME) ? LEGACY_HOME : DEFAULT_HOME);
export const runDir = (id: string) => join(HOME, 'runs', id);
export function newRunId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const base = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  // 同一秒内新建多次运行时加序号，避免共用一个运行目录
  let id = base;
  for (let n = 2; existsSync(runDir(id)); n++) id = `${base}-${n}`;
  return id;
}
