// 主进程推给界面的运行视图，以及双方共用的 IPC 类型。界面只引用类型。
import type { AgentKind } from './agents.ts';
import type { Answer, Artifact, CardStage, DecisionCard, NoticeLevel, ProgressEvent } from './desk.ts';
import type { AgentAssign, Settings } from './settings.ts';
import type { RunState, StageId } from './store.ts';

// running 模型在干活；waiting 等拍板；chat 创意阶段等你回复；paused 未在运行（可继续）
export type RunStatus = 'running' | 'waiting' | 'chat' | 'paused' | 'error' | 'done';

export interface ChatMsg { who: 'me' | 'model'; text: string }
export interface Notice { level: NoticeLevel; text: string; at: string }

export interface RunView {
  id: string;
  repo: string;
  repoName: string;
  request: string;
  stage: CardStage;
  status: RunStatus;
  card?: DecisionCard;
  chat: ChatMsg[];
  log: ProgressEvent[];
  notices: Notice[];
  error?: string;
  costUsd: number;
  agents: RunState['agents'];
  branch: string;
  worktree: string;
  baseSha: string;
  merged: boolean;
}

export interface StageArtifacts { artifacts: Artifact[]; layout?: 'compare' }

export interface EnvCheck {
  agent: AgentKind;
  path: string;
  version?: string;
  ping?: string;
  error?: string;
}

export interface GavelApi {
  listRuns(): Promise<RunView[]>;
  newRun(repo: string, request: string, agents: AgentAssign): Promise<string>;
  resume(id: string): Promise<void>;
  answer(id: string, a: Answer): Promise<void>;
  chat(id: string, text: string | null): Promise<void>;
  pickRepo(): Promise<string | null>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  openPath(path: string): Promise<void>;
  getSettings(): Promise<Settings & { env: { claudeConfigDir?: string } }>;
  saveSettings(s: Settings): Promise<void>;
  checkEnv(ping: boolean): Promise<EnvCheck[]>;
  stageArtifacts(id: string, stage: StageId): Promise<StageArtifacts>;
  onRun(cb: (v: RunView) => void): () => void;
}
