// 运行状态：每次运行一个目录，state.json 记录进度，可随时中断后续跑。
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentKind } from './agents.ts';

export const STAGES = ['brief', 'plan', 'review', 'exec', 'verify'] as const;
export type StageId = (typeof STAGES)[number];
export const STAGE_NAMES: Record<StageId, string> = {
  brief: '01 创意', plan: '02 规划', review: '03 评审', exec: '04 主笔', verify: '05 复核',
};

export interface Decision { at: string; stage: StageId; action: string; note?: string }

export interface RunState {
  id: string;
  repo: string;
  request: string;
  baseSha: string;
  baseBranch: string;
  branch: string;
  worktree: string;
  stage: StageId | 'done';
  // 每个阶段用哪个模型
  agents: { brief: AgentKind; planA: AgentKind; planB: AgentKind; review: AgentKind; exec: AgentKind; verify: AgentKind };
  briefSession?: string;
  planRejected?: 'A' | 'B';
  planFeedback?: string;
  reviewFeedback?: string;
  // 甲/乙 分别对应哪份方案，每次评审重新随机
  reviewMap?: { 甲: 'A' | 'B'; 乙: 'A' | 'B' };
  execSession?: string;
  execAttempt: number;
  fixIssues?: string;
  verifyAttempt: number;
  costUsd: number;
  decisions: Decision[];
}

// 数据目录 ~/.gavel；改名前的 ~/.paiban 还在、新目录还没建时继续用旧目录，避免打断进行中的运行
const LEGACY_HOME = join(homedir(), '.paiban');
const DEFAULT_HOME = join(homedir(), '.gavel');
export const HOME = process.env.GAVEL_HOME ?? (!existsSync(DEFAULT_HOME) && existsSync(LEGACY_HOME) ? LEGACY_HOME : DEFAULT_HOME);
export const runDir = (id: string) => join(HOME, 'runs', id);
export const stageDir = (s: RunState, stage: StageId) => join(runDir(s.id), `${STAGES.indexOf(stage) + 1}-${stage}`);

export async function saveState(s: RunState) {
  await mkdir(runDir(s.id), { recursive: true });
  await writeFile(join(runDir(s.id), 'state.json'), JSON.stringify(s, null, 2));
}

export async function loadState(id: string): Promise<RunState> {
  return JSON.parse(await readFile(join(runDir(id), 'state.json'), 'utf8'));
}

export async function listRuns(): Promise<RunState[]> {
  const dir = join(HOME, 'runs');
  if (!existsSync(dir)) return [];
  const ids = (await readdir(dir)).sort();
  const out: RunState[] = [];
  for (const id of ids) {
    try { out.push(await loadState(id)); } catch { /* 跳过损坏的目录 */ }
  }
  return out;
}

export function newRunId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const base = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  // 同一秒内新建多次运行时加序号，避免共用一个运行目录
  let id = base;
  for (let n = 2; existsSync(runDir(id)); n++) id = `${base}-${n}`;
  return id;
}
