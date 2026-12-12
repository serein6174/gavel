// 拍板台接口：阶段逻辑只提出决策卡并等待回答，展示与交互由具体实现负责（终端 / 桌面界面）。
import type { RunState, StageId } from './store.ts';

export type CardStage = StageId | 'done';

export type Artifact =
  | { kind: 'markdown'; label: string; path: string }
  | { kind: 'diff'; label: string; path: string }
  // json 给界面渲染成表格，md 给终端直接打印
  | { kind: 'review'; label: string; json: string; md: string }
  | { kind: 'verify'; label: string; json: string; md: string };

export interface Action {
  key: string;
  label: string;
  // text：附一段意见；edit：编辑 editPath 指向的文件，编辑完回到同一张卡；
  // issues：从复核问题里挑选要修的，可附意见；back：选择回退到哪一步
  input?: 'text' | 'edit' | 'issues' | 'back';
  inputPrompt?: string;
  editPath?: string;
  danger?: boolean;
}

export interface DecisionCard {
  stage: CardStage;
  title: string;
  // 终端直接打印的摘要；界面可作为卡片说明
  summary?: string;
  artifacts: Artifact[];
  // compare：前两个产出左右并排
  layout?: 'compare';
  actions: Action[];
  // 带 back 动作时可回退的阶段
  backTo?: StageId[];
  // issues 动作的候选问题
  issues?: string[];
}

export interface Answer {
  key: string;
  text?: string;
  issues?: string[];
  stage?: StageId;
}

export interface ProgressEvent {
  label: string;
  kind: 'start' | 'tool' | 'cmd' | 'file' | 'text';
  text: string;
  at: string;
}

export type NoticeLevel = 'info' | 'warn' | 'ok' | 'error';

export interface Desk {
  enterStage(s: RunState, stage: CardStage, subtitle: string): void;
  decide(s: RunState, card: DecisionCard): Promise<Answer>;
  // 创意阶段：展示模型回复、读取用户下一句；返回 null 表示「定方向」
  chatReply(s: RunState, text: string): void;
  chatInput(s: RunState): Promise<string | null>;
  progress(s: RunState, ev: ProgressEvent): void;
  notice(s: RunState, level: NoticeLevel, text: string): void;
  stateChanged?(s: RunState): void;
}
