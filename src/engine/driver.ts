// 驱动循环：每次找出执行顺序里第一块无效的积木，让它产出、等人拍板，再按拍板结果推进。
// 回退、重做、打回都只是改状态；下一圈循环自然会走到该重跑的那块积木。
import { cp } from 'node:fs/promises';
import type { Desk } from '../desk.ts';
import { codePack } from '../packs/code/index.ts';
import {
  beginAttempt, currentAttempt, finalize, finishAttempt, iterOf, lockRun, markInterrupted, newRun, nextStage, nodeOf, recordDecision, redo, reopen, saveRun, templateDirOf,
  type RunV2, costLine,
} from '../state.ts';
import { newRunId } from '../store.ts';
import { loadTemplate, templateDir } from '../template/load.ts';
import type { Kind, StageSpec } from '../template/types.ts';
import { checkBindings, order, resolveRoles } from '../template/validate.ts';
import { createFolderWorkspace, createGitWorkspace, openWorkspace } from '../workspace.ts';
import { ask, decide, feedbackLoop, pending, save, Pause, type AutoResult, type Ctx, type KindHandler, type Outcome } from './ctx.ts';
import { chat } from './kinds/chat.ts';
import { deliver } from './kinds/deliver.ts';
import { execute } from './kinds/execute.ts';
import { judge } from './kinds/judge.ts';
import { parallel } from './kinds/parallel.ts';
import { run as runCommand } from './kinds/run.ts';
import { split } from './kinds/split.ts';
import { verify } from './kinds/verify.ts';

export const handlers: Record<Kind, KindHandler> = { chat, parallel, judge, split, execute, verify, run: runCommand, deliver };

// 新建一次运行。前面几步（读模板、查角色、看仓库）都不落盘，任何一步失败都不会留下半个运行。
export async function createRun(
  repoArg: string, request: string, templateId = 'default', roles: Record<string, string> = {},
  // params：模板里除需求之外的参数；budgetUsd：花费上限，不给就用模板里写的
  opts: { params?: Record<string, string>; budgetUsd?: number; pageCheck?: boolean; decisionsByStage?: Record<string, string> } = {},
): Promise<RunV2> {
  if (!request.trim()) throw new Error('需求不能为空');
  const dir = templateDir(templateId);
  if (!dir) throw new Error(`没有名为 ${templateId} 的模板`);
  const t = await loadTemplate(dir, codePack);
  const bound = resolveRoles(t, roles);
  const check = checkBindings(t, { ...bound, ...roles });
  if (check.errors.length) throw new Error(check.errors.join('\n'));

  const params: Record<string, string> = {};
  for (const [k, p] of Object.entries(t.params)) {
    const v = k === 'request' ? request : (opts.params?.[k] ?? p.default);
    if (v === undefined) throw new Error(`此流程需要参数「${p.label ?? k}」（${k}），尚未提供`);
    params[k] = v;
  }
  for (const k of Object.keys(opts.params ?? {})) if (!(k in t.params)) throw new Error(`模板里没有参数 ${k}`);
  params.request = request;
  for (const s of order(t)) {
    if (s.kind === 'run' && !s.command!.replace(/\$\{params\.([\w-]+)\}/g, (_m, k: string) => params[k] ?? '').trim()) {
      throw new Error(`「${s.name}」要执行的命令为空，请填写对应的参数`);
    }
  }
  // 明确给 0 表示这次不设上限；没给就用模板里写的
  const budgetUsd = opts.budgetUsd === 0 ? undefined : (opts.budgetUsd ?? t.limits?.budget_usd);

  const stages = new Map(order(t).map((stage) => [stage.id, stage]));
  for (const [id, choice] of Object.entries(opts.decisionsByStage ?? {})) {
    const stage = stages.get(id);
    const allowed = stage?.kind === 'deliver' ? ['manual', 'finish'] : ['manual', 'on-issue', 'auto'];
    if (!stage || !allowed.includes(choice)) throw new Error(`步骤 ${id} 的拍板选项无效`);
  }

  const id = newRunId();
  const workspace = t.pack.workspace === 'folder' ? await createFolderWorkspace(repoArg, id) : await createGitWorkspace(repoArg, id);
  const run = newRun({ id, params, workspace, templateId, templateHash: t.hash, roles: bound, budgetUsd, decisionsByStage: opts.decisionsByStage, ...(opts.pageCheck ? { pageCheck: true } : {}) }, t);
  // 模板整份拷进运行目录：之后改模板不影响这次运行。先拷模板再存状态，中途被杀也不会留下没有模板的运行
  await cp(dir, templateDirOf(id), { recursive: true });
  await saveRun(run);
  return run;
}

export async function drive(run: RunV2, desk: Desk): Promise<void> {
  const release = await lockRun(run.id);
  try {
    const t = await loadTemplate(templateDirOf(run.id), codePack);
    const ctx: Ctx = { run, t, pack: t.pack, desk, ws: openWorkspace(run.workspace) };
    if (markInterrupted(run).length) await save(ctx);
    for (const w of checkBindings(t, run.roles).warnings) desk.notice(run, 'warn', w);

    while (!run.done) {
      const stage = nextStage(run, t);
      if (!stage) { run.done = true; await save(ctx); break; }
      const h = handlers[stage.kind];
      desk.enterStage(run, stage.id, h.subtitle(ctx, stage), stage.name);

      if (!currentAttempt(run, t, stage.id)) {
        if (!(await withinBudget(ctx, stage))) return;
        const a = await beginAttempt(run, t, stage.id, stage.role ?? stage.roles?.join('+') ?? 'engine');
        await save(ctx);
        let out;
        try {
          out = await h.produce(ctx, stage, a);
        } catch (e) {
          if (!(e instanceof Pause)) throw e;
          // 你选了先停下：这次尝试作废，运行暂停，之后可以继续
          a.status = 'interrupted';
          await save(ctx);
          desk.notice(run, 'warn', e.message);
          return;
        }
        await finishAttempt(run, stage.id, a.n, out.outputs, { sessionId: out.sessionId, costUsd: a.costUsd ?? 0 });
        await save(ctx);
      }

      const o = await settle(ctx, stage, h);
      switch (o.type) {
        case 'final':
          finalize(run, stage.id, pending(ctx, stage).n);
          break;
        case 'redo':
          redo(run, t, stage.id, o);
          break;
        case 'back':
          await reopen(run, t, o.to);
          break;
        case 'passed': {
          finalize(run, stage.id, pending(ctx, stage).n);
          nodeOf(run, stage.id).data.passed = o.value;
          const loop = feedbackLoop(ctx, stage);
          if (!o.value && loop) {
            // 不通过：循环多一轮，问题清单交给执行积木。轮次变了，循环体里的积木自然失效重跑
            run.loops[loop.loop] = { iter: iterOf(run, loop.loop) + 1 };
            const to = nodeOf(run, loop.feedback.to);
            to.feedback = o.feedback;
            // 同一项连续没过、模板指定了换谁、这个角色也绑了模型：这一轮换人修
            const other = o.escalate ? loop.feedback.escalate : undefined;
            to.fixRole = other && run.roles[other] ? other : undefined;
          }
          break;
        }
        case 'stop':
          finalize(run, stage.id, pending(ctx, stage).n);
          run.done = true;
          break;
        case 'pause':
          await save(ctx);
          return;
      }
      await save(ctx);
    }
  } finally {
    await release();
  }
}

// 花费到了上限就停下来问。返回 false 表示你选了先停
async function withinBudget(ctx: Ctx, stage: StageSpec): Promise<boolean> {
  const { run } = ctx;
  // 跑命令和合并不花钱，不该被预算拦住
  if (stage.kind === 'run' || stage.kind === 'deliver') return true;
  if (!run.budgetUsd || run.costUsd < run.budgetUsd) return true;
  const step = run.budgetStep ?? run.budgetUsd;
  const ans = await ask(ctx, stage, {
    title: `已花费 $${run.costUsd.toFixed(2)}，达到预算上限 $${run.budgetUsd.toFixed(2)}`,
    summary: `${costLine(run)}\n下一步是「${stage.name}」。花费仅统计 claude 命令行和已填写价格的接口模型，不含 codex、gemini 命令行。`,
    artifacts: [],
    actions: [
      { key: 'y', label: `追加 $${step.toFixed(2)}，继续` },
      { key: 'n', label: '暂停运行' },
    ],
  }, false);
  if (ans.key !== 'y') {
    await decide(ctx, stage, 'budget-stop');
    ctx.desk.notice(run, 'warn', '已达预算上限，运行已暂停');
    return false;
  }
  run.budgetUsd += step;
  await decide(ctx, stage, 'budget-raise', `$${run.budgetUsd.toFixed(2)}`);
  return true;
}

// 这块积木的产出怎么定：按它的 gate 档位，要么出卡等你拍板，要么按规则自动定
async function settle(ctx: Ctx, stage: StageSpec, h: KindHandler): Promise<Outcome> {
  const choice = ctx.run.decisionsByStage?.[stage.id];
  const gate = choice === 'manual' ? 'always' : choice ?? stage.gate;
  const auto: AutoResult | undefined = gate !== 'always' && h.auto ? await h.auto(ctx, stage) : undefined;
  if (!auto) return h.gate(ctx, stage);

  // 自动打回也有上限：到了循环的轮数上限就必须叫人
  const loop = auto.outcome.type === 'passed' && !auto.outcome.value ? feedbackLoop(ctx, stage) : undefined;
  const atMax = loop && iterOf(ctx.run, loop.loop) >= loop.max;
  const why = atMax ? `已循环 ${iterOf(ctx.run, loop!.loop)} 轮，达到上限 ${loop!.max} 轮。${auto.issue ?? ''}`
    : auto.must || (gate === 'on-issue' && auto.issue) ? auto.issue
    : undefined;
  if (why) {
    ctx.why = why;
    try { return await h.gate(ctx, stage); } finally { ctx.why = undefined; }
  }

  const o = auto.outcome;
  const action = o.type === 'passed' ? (o.value ? 'accept' : 'send-back') : 'approve';
  await recordDecision(ctx.run, stage.id, action, o.type === 'passed' ? o.feedback : undefined, { auto: true });
  ctx.desk.notice(ctx.run, 'info', o.type === 'passed' && !o.value ? `「${stage.name}」未通过，已自动退回修复` : `「${stage.name}」已自动通过`);
  return o;
}

