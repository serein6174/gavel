// 给界面和命令行看的运行概况：每块积木现在是什么状态、流程走到哪了。
import { existsSync, readFileSync } from 'node:fs';
import type { TaskList } from '../tasks.ts';
import type { SplitData } from './subtasks.ts';
import { join } from 'node:path';
import type { Artifact } from '../desk.ts';
import { codePack } from '../packs/code/index.ts';
import { authorOf, blind } from './kinds/parallel.ts';
import { currentAttempt, finalAttempt, isValid, nextStage, outputFile, templateDirOf, type RunV2 } from '../state.ts';
import { runDir } from '../store.ts';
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
  // 有几个模型参与、人是否亲自参与（对话、交付）
  models: number;
  human: boolean;
  // 这一步什么时候叫你
  gate: StageSpec['gate'];
  status: StageStatus;
  roleModels?: Record<string, string>;
  // 拆分并行：每条任务和它现在的状态
  tasks?: { id: string; title: string; status: string; rounds: number }[];
}

// 拆分并行的每条任务：清单来自拆分那一步的定稿，状态来自执行积木的私有数据
function subtaskViews(run: RunV2, s: StageSpec): StageView['tasks'] {
  const a = finalAttempt(run, s.split!);
  if (!a?.outputs.json) return undefined;
  let list: TaskList;
  try { list = JSON.parse(readFileSync(outputFile(run, a, 'json'), 'utf8')); } catch { return undefined; }
  const data = run.nodes[s.id]?.data.split as SplitData | undefined;
  return list.tasks.map((t) => ({ id: t.id, title: t.title, status: data?.tasks[t.id]?.status ?? 'waiting', rounds: data?.tasks[t.id]?.rounds ?? 0 }));
}

export const runTemplate = (run: RunV2): Promise<Template> => loadTemplate(templateDirOf(run.id), codePack);

function desc(s: StageSpec): string {
  if (s.kind === 'chat') return '你 + 1 个模型';
  if (s.kind === 'deliver') return '由你确认';
  if (s.kind === 'run') return '执行命令';
  if (s.split) return `分头做，同时 ${s.parallel ?? 3} 条`;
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
    const decision = run.decisionsByStage?.[s.id];
    const gate = decision === 'manual' ? 'always'
      : decision === 'finish' || decision === 'auto' ? 'auto'
      : decision === 'on-issue' ? 'on-issue' : s.gate;
    const unattendedChat = s.kind === 'chat' && (decision === 'auto' || decision === 'on-issue');
    const human = (s.kind === 'chat' && !unattendedChat) || (s.kind === 'deliver' && decision !== 'finish');
    const models = s.kind === 'deliver' || s.kind === 'run' ? 0 : (s.roles?.length ?? 1);
    const attempt = status === 'final' ? finalAttempt(run, s.id)
      : status === 'awaiting' ? currentAttempt(run, t, s.id)
      : status === 'running' ? node?.attempts.at(-1) : undefined;
    const reported = blind(s) && status !== 'final' ? undefined : attempt?.reportedModels;
    const roleModels = reported ? { ...(attempt?.roleModels ?? run.roles), ...reported } : attempt?.roleModels;
    return { id: s.id, name: s.name, kind: s.kind, desc: decision === 'finish' ? '成果留在工作区' : unattendedChat ? '根据需求生成简报' : desc(s), models, human, gate, status, roleModels, ...(s.split ? { tasks: subtaskViews(run, s) } : {}) };
  });
}

// 流程现在停在哪块积木；走完了返回 null
export function currentStage(run: RunV2, t: Template): StageSpec | null {
  return run.done ? null : nextStage(run, t);
}

// 某块积木目前能看的产出（等拍板的、定稿的，或最近一次跑完的），供界面查看历史
export function stageArtifacts(run: RunV2, t: Template, stageId: string): { artifacts: Artifact[]; layout?: 'compare' } {
  const s = order(t).find((x) => x.id === stageId);
  const node = run.nodes[stageId];
  const a = s && (currentAttempt(run, t, stageId) ?? finalAttempt(run, stageId) ?? node?.attempts.findLast((x) => x.status === 'done'));
  if (!s || !a || s.kind === 'deliver') return { artifacts: [] };
  const pack = t.pack;
  const type = pack.types[s.output!.type];
  const f = (name: string) => outputFile(run, a, name);
  const md = (label: string, path: string): Artifact => ({ kind: 'markdown', label, path });
  let list: Artifact[] = [];
  switch (s.kind) {
    case 'chat':
      list = [md(type.label, f('main')), md('对话记录', join(runDir(run.id), 'stages', s.id, 'chat.md'))];
      break;
    case 'parallel':
      // 匿名的并行积木，定稿之前不显示是谁出的
      list = Object.keys(a.outputs).sort().map((k) => md(blind(s) && !isValid(run, t, s.id) ? `${type.label} ${k}` : `${type.label} ${k}（${(a.roleModels ?? run.roles)[authorOf(s, a, k)]}）`, f(k)));
      break;
    case 'judge':
      list = [
        'scores' in a.outputs ? { kind: 'review', label: pack.types.scores.label, json: f('scores'), md: f('report') } : md(pack.types.scores.label, f('report')),
        md(`定稿${type.label}`, f('main')),
      ];
      break;
    case 'execute':
      list = [{ kind: 'diff', label: type.label, path: f('main') }, md('执行日志', f('log'))];
      break;
    case 'verify':
      list = [{ kind: 'verify', label: type.label, json: f('main'), md: f('report') }];
      break;
    case 'run':
      list = [md(type.label, f('report'))];
      break;
  }
  const artifacts = list.filter((x) => existsSync(x.kind === 'review' || x.kind === 'verify' ? x.json : x.path));
  return { artifacts, layout: s.kind === 'parallel' && artifacts.length === 2 ? 'compare' : undefined };
}
