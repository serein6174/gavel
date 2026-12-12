import type { GavelApi } from '../../src/view.ts';

declare global {
  interface Window { gavel: GavelApi }
}

export const api = window.gavel;

// 积木在流程里的序号和名字，如「02 规划」
export function stageLabel(run: { stages: { id: string; name: string }[] }, id: string): string {
  const i = run.stages.findIndex((s) => s.id === id);
  return i < 0 ? id : `${String(i + 1).padStart(2, '0')} ${run.stages[i].name}`;
}

export const STATUS_TEXT: Record<string, string> = {
  running: '模型干活中', waiting: '等你拍板', chat: '等你回复', paused: '已暂停', error: '出错', done: '已完成',
};
