// 积木处理器共用的上下文和小工具：调模型、读输入、拼卡片、记人工改动。
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { callAgent, type Access, type AgentKind, type AgentResult } from '../agents.ts';
import { modelInfo } from '../models.ts';
import type { Action, Answer, DecisionCard, Desk } from '../desk.ts';
import type { ArtifactType, Pack } from '../packs/types.ts';
import {
  attemptDir, beginAttempt, currentAttempt, finalAttempt, finishAttempt, outputFile, recordDecision, saveRun, templateDirOf,
  type Attempt, type RunV2,
} from '../state.ts';
import { runDir } from '../store.ts';
import type { StageSpec, Template } from '../template/types.ts';
import { order } from '../template/validate.ts';
import type { Workspace } from '../workspace.ts';

export interface Ctx {
  run: RunV2;
  t: Template;
  pack: Pack;
  desk: Desk;
  ws: Workspace;
}

// 拍板的结果，由驱动循环统一处理
export type Outcome =
  | { type: 'final' }
  // 同一块积木再跑一次；fresh：不带意见从头来
  | { type: 'redo'; feedback?: string; fresh?: boolean }
  | { type: 'back'; to: string }
  // 仅复核：结论是否通过；不通过时带上交给执行积木的待修复问题
  | { type: 'passed'; value: boolean; feedback?: string }
  // 仅交付：stop 这次运行到此结束；pause 没做成，先停下，之后可以再来
  | { type: 'stop' }
  | { type: 'pause' };

export interface Produced {
  // 输出名 → 文件路径，或 { file, hash }
  outputs: Record<string, string | { file: string; hash: string }>;
  sessionId?: string;
}

export interface KindHandler {
  // 进入这块积木时显示的一句说明
  subtitle(ctx: Ctx, stage: StageSpec): string;
  produce(ctx: Ctx, stage: StageSpec, a: Attempt): Promise<Produced>;
  gate(ctx: Ctx, stage: StageSpec): Promise<Outcome>;
}

const COUNT = ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九'];
export const count = (n: number) => COUNT[n] ?? String(n);

export const stageDirOf = (ctx: Ctx, stage: StageSpec) => join(runDir(ctx.run.id), 'stages', stage.id);
export const typeOf = (ctx: Ctx, stage: StageSpec): ArtifactType => ctx.pack.types[stage.output!.type];
export const stageById = (ctx: Ctx, id: string): StageSpec => order(ctx.t).find((s) => s.id === id)!;
export const modelOf = (ctx: Ctx, role: string) => ctx.run.roles[role] as AgentKind;
export const read = (p: string) => readFile(p, 'utf8');

export const save = async (ctx: Ctx) => {
  await saveRun(ctx.run);
  ctx.desk.stateChanged?.(ctx.run);
};

// 下一块积木的名字，用在「通过，进入 xx」这类按钮上
export function nextName(ctx: Ctx, stage: StageSpec): string {
  const all = order(ctx.t);
  return all[all.findIndex((s) => s.id === stage.id) + 1]?.name ?? '完成';
}

// 调一次模型：进度显示、日志文件、累计花费都在这里处理
export async function agent(
  ctx: Ctx, stage: StageSpec, a: Attempt, label: string, role: string,
  call: { access: Access; system?: string; prompt: string; schema?: object; resume?: string; inWorkspace?: boolean },
): Promise<AgentResult> {
  const model = modelOf(ctx, role);
  const ev = (kind: 'start' | 'tool' | 'cmd' | 'file' | 'text', text: string) =>
    ctx.desk.progress(ctx.run, { label, kind, text, at: new Date().toISOString() });
  ev('start', `${label}：${model}${call.resume ? '（续接会话）' : ''}`);
  // 只读的积木看仓库本身；要写、要跑命令的，以及要看改动的（复核）在工作区里
  const { inWorkspace, ...rest } = call;
  // 走接口的模型没有工具，只读的步骤交给它时按「不碰仓库」来调
  if (modelInfo(model)?.api && rest.access === 'read') rest.access = 'none';
  const cwd = call.access === 'write' || inWorkspace ? ctx.ws.workPath() : ctx.ws.sourcePath();
  const r = await callAgent({ ...rest, agent: model, cwd, logFile: join(attemptDir(ctx.run.id, stage.id, a.n), `${label}.jsonl`), onEvent: ev });
  ctx.run.costUsd += r.costUsd ?? 0;
  a.costUsd = (a.costUsd ?? 0) + (r.costUsd ?? 0);
  await save(ctx);
  return r;
}

// 解析提示词引用：内置的从领域包取，其余从运行目录里的模板副本读
export function promptText(ctx: Ctx, ref: string): string {
  if (ref.startsWith('builtin:')) return ctx.pack.prompts[ref.slice(8)];
  return readFileSync(join(templateDirOf(ctx.run.id), ref), 'utf8').replace(/\n$/, '');
}

// 一个输入给模型看时的标题和正文
async function inputOf(ctx: Ctx, ref: string): Promise<{ label: string; text: string }> {
  if (ref.startsWith('params.')) {
    const k = ref.slice(7);
    return { label: ctx.t.params[k]?.label ?? k, text: ctx.run.params[k] ?? '' };
  }
  const src = stageById(ctx, ref);
  const a = finalAttempt(ctx.run, ref)!;
  const type = typeOf(ctx, src);
  switch (src.kind) {
    case 'execute':
      return { label: `${src.name}的执行日志`, text: await read(outputFile(ctx.run, a, 'log')) };
    case 'verify':
      return { label: type.label, text: await read(outputFile(ctx.run, a, 'report')) };
    case 'judge':
      return { label: `定稿${type.label}`, text: await read(outputFile(ctx.run, a, 'main')) };
    case 'parallel': {
      const parts = await Promise.all(Object.keys(a.outputs).sort().map(async (k) => `## ${type.label} ${k}\n${await read(outputFile(ctx.run, a, k))}`));
      return { label: type.label, text: parts.join('\n\n') };
    }
    default:
      return { label: type.label, text: await read(outputFile(ctx.run, a, 'main')) };
  }
}

// 提示词里能用的输入变量：{{inputs}} 是全部输入（各带标题），{{input1}}、{{input1.label}}… 是单个
export async function inputVars(ctx: Ctx, stage: StageSpec): Promise<Record<string, string>> {
  const vars: Record<string, string> = {};
  const parts: string[] = [];
  for (const [i, ref] of stage.inputs.entries()) {
    const { label, text } = await inputOf(ctx, ref);
    vars[`input${i + 1}`] = text;
    vars[`input${i + 1}.label`] = label;
    parts.push(`## ${label}\n${text}`);
  }
  vars.inputs = parts.join('\n\n');
  return vars;
}

// 跑完、等拍板的那次尝试
export function pending(ctx: Ctx, stage: StageSpec): Attempt {
  const a = currentAttempt(ctx.run, ctx.t, stage.id);
  if (!a) throw new Error(`积木 ${stage.id} 没有等待拍板的产出`);
  return a;
}

// 把人的改动记成一次新的尝试：沿用上一次的输出，替换其中几项，去掉其中几项
export async function humanAttempt(ctx: Ctx, stage: StageSpec, base: Attempt, change: { set?: Record<string, string>; drop?: string[] }): Promise<Attempt> {
  const a = await beginAttempt(ctx.run, ctx.t, stage.id, 'human');
  const dir = attemptDir(ctx.run.id, stage.id, a.n);
  const outputs: Record<string, string | { file: string; hash: string }> = {};
  for (const [name, o] of Object.entries(base.outputs)) {
    if (change.drop?.includes(name)) continue;
    const to = join(dir, basename(o.file));
    if (change.set && name in change.set) await writeFile(to, change.set[name]);
    else await copyFile(outputFile(ctx.run, base, name), to);
    // 没改过的输出沿用原来的哈希（改动集的哈希是提交号，不能按文件内容重算）
    outputs[name] = change.set && name in change.set ? to : { file: to, hash: o.hash };
  }
  await finishAttempt(ctx.run, stage.id, a.n, outputs);
  await save(ctx);
  return a;
}

// 编辑用的草稿：界面改的是这份副本，确认后才记成一次新的尝试
export async function editCopy(ctx: Ctx, stage: StageSpec, file: string): Promise<string> {
  const dir = join(stageDirOf(ctx, stage), 'edit');
  await mkdir(dir, { recursive: true });
  const to = join(dir, basename(file));
  await copyFile(file, to);
  return to;
}

// 读回编辑后的草稿；空内容不算数
export async function takeEdit(ctx: Ctx, draft: string): Promise<string | null> {
  const text = await read(draft);
  if (text.trim()) return text;
  ctx.desk.notice(ctx.run, 'warn', '编辑后的内容为空，已保留原来的版本');
  return null;
}

const backAction = (): Action => ({ key: 'b', label: '回退到前面某一步', input: 'back' });

// 出一张决策卡。withBack：带上「回退」动作（前面没有积木时自动省略）
export async function ask(ctx: Ctx, stage: StageSpec, card: Omit<DecisionCard, 'stage' | 'backTo' | 'stageNames'>, withBack = true): Promise<Answer> {
  const all = order(ctx.t);
  const before = all.slice(0, all.findIndex((s) => s.id === stage.id));
  const back = withBack && before.length > 0;
  return ctx.desk.decide(ctx.run, {
    ...card,
    stage: stage.id,
    actions: back ? [...card.actions, backAction()] : card.actions,
    ...(back ? { backTo: before.map((s) => s.id), stageNames: Object.fromEntries(before.map((s) => [s.id, s.name])) } : {}),
  });
}

// 处理「回退」动作：记下决策，交给驱动循环
export async function goBack(ctx: Ctx, stage: StageSpec, a: Answer): Promise<Outcome> {
  await recordDecision(ctx.run, stage.id, 'back', a.stage);
  return { type: 'back', to: a.stage! };
}

export const decide = (ctx: Ctx, stage: StageSpec, action: string, note?: string) => recordDecision(ctx.run, stage.id, action, note);
