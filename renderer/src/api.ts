import type { PaibanApi } from '../../src/view.ts';

declare global {
  interface Window { paiban: PaibanApi }
}

export const api = window.paiban;

export const STAGES = ['brief', 'plan', 'review', 'exec', 'verify'] as const;
export const STAGE_NAMES: Record<string, string> = { brief: '创意', plan: '规划', review: '评审', exec: '主笔', verify: '复核', done: '完成' };
export const STAGE_DESC: Record<string, string> = {
  brief: '我 + 1 个模型', plan: '2 个模型', review: '1 个模型', exec: '1 个模型', verify: '1 个模型',
};
export const STATUS_TEXT: Record<string, string> = {
  running: '模型干活中', waiting: '等你拍板', chat: '等你回复', paused: '已暂停', error: '出错', done: '已完成',
};
