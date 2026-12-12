// 给界面和命令行看的运行概况：每块积木现在是什么状态、流程走到哪了。
import { codePack } from '../packs/code/index.ts';
import { currentAttempt, isValid, nextStage, templateDirOf, type RunV2 } from '../state.ts';
import { loadTemplate } from '../template/load.ts';
import type { StageSpec, Template } from '../template/types.ts';
import { order } from '../template/validate.ts';

// pending 还没轮到；running 模型在跑；awaiting 等拍板；final 已定稿；stale 定过稿但上游变了，要重跑
export type StageStatus = 'pending' | 'running' | 'awaiting' | 'final' | 'stale';

export interface StageView {
  id: string;
  name: string;
  kind: StageSpec['kind'];
  // 谁来做，如「2 个模型」
  desc: string;
  status: StageStatus;
}

export const runTemplate = (run: RunV2): Promise<Template> => loadTemplate(templateDirOf(run.id), codePack);

function desc(s: StageSpec): string {
  if (s.kind === 'chat') return '我 + 1 个模型';
  if (s.kind === 'deliver') return '你来决定';
  return `${s.roles?.length ?? 1} 个模型`;
}

export function stageViews(run: RunV2, t: Template): StageView[] {
  return order(t).map((s) => {
    const node = run.nodes[s.id];
    let status: StageStatus = 'pending';
    if (isValid(run, t, s.id)) status = 'final';
    else if (node?.attempts.at(-1)?.status === 'running') status = 'running';
    else if (currentAttempt(run, t, s.id)) status = 'awaiting';
    else if (node?.final !== undefined) status = 'stale';
    return { id: s.id, name: s.name, kind: s.kind, desc: desc(s), status };
  });
}

// 流程现在停在哪块积木；走完了返回 null
export function currentStage(run: RunV2, t: Template): StageSpec | null {
  return run.done ? null : nextStage(run, t);
}
