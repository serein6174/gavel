// 驱动循环：每次找出执行顺序里第一块无效的积木，让它产出、等人拍板，再按拍板结果推进。
// 回退、重做、打回都只是改状态；下一圈循环自然会走到该重跑的那块积木。
import { cp } from 'node:fs/promises';
import type { Desk } from '../desk.ts';
import { codePack } from '../packs/code/index.ts';
import {
  beginAttempt, currentAttempt, finalize, finishAttempt, iterOf, lockRun, markInterrupted, newRun, nextStage, nodeOf, redo, reopen, saveRun, templateDirOf,
  type RunV2,
} from '../state.ts';
import { newRunId } from '../store.ts';
import { loadTemplate, templateDir } from '../template/load.ts';
import type { Kind } from '../template/types.ts';
import { checkBindings, resolveRoles } from '../template/validate.ts';
import { createGitWorkspace, openWorkspace } from '../workspace.ts';
import { pending, save, type Ctx, type KindHandler } from './ctx.ts';
import { chat } from './kinds/chat.ts';
import { deliver } from './kinds/deliver.ts';
import { execute } from './kinds/execute.ts';
import { judge } from './kinds/judge.ts';
import { parallel } from './kinds/parallel.ts';
import { feedbackLoop, verify } from './kinds/verify.ts';

export const handlers: Record<Kind, KindHandler> = { chat, parallel, judge, execute, verify, deliver };

// 新建一次运行。前面几步（读模板、查角色、看仓库）都不落盘，任何一步失败都不会留下半个运行。
export async function createRun(repoArg: string, request: string, templateId = 'default', roles: Record<string, string> = {}): Promise<RunV2> {
  if (!request.trim()) throw new Error('需求为空');
  const dir = templateDir(templateId);
  if (!dir) throw new Error(`没有名为 ${templateId} 的模板`);
  const t = await loadTemplate(dir, codePack);
  const bound = resolveRoles(t, roles);
  const check = checkBindings(t, { ...bound, ...roles });
  if (check.errors.length) throw new Error(check.errors.join('\n'));

  const id = newRunId();
  const workspace = await createGitWorkspace(repoArg, id);
  const run = newRun({ id, params: { request }, workspace, templateId, templateHash: t.hash, roles: bound }, t);
  // 模板整份拷进运行目录：之后改模板不影响这次运行。先拷模板再存状态，中途被杀也不会留下没有模板的运行
  await cp(dir, templateDirOf(id), { recursive: true });
  await saveRun(run);
  return run;
}

export async function drive(run: RunV2, desk: Desk): Promise<void> {
  const release = await lockRun(run.id);
  try {
    const t = await loadTemplate(templateDirOf(run.id), codePack);
    const ctx: Ctx = { run, t, pack: codePack, desk, ws: openWorkspace(run.workspace) };
    if (markInterrupted(run).length) await save(ctx);
    for (const w of checkBindings(t, run.roles).warnings) desk.notice(run, 'warn', w);

    while (!run.done) {
      const stage = nextStage(run, t);
      if (!stage) { run.done = true; await save(ctx); break; }
      const h = handlers[stage.kind];
      desk.enterStage(run, stage.id, h.subtitle(ctx, stage), stage.name);

      if (!currentAttempt(run, t, stage.id)) {
        const a = await beginAttempt(run, t, stage.id, stage.role ?? stage.roles?.join('+') ?? 'engine');
        await save(ctx);
        const out = await h.produce(ctx, stage, a);
        await finishAttempt(run, stage.id, a.n, out.outputs, { sessionId: out.sessionId, costUsd: a.costUsd ?? 0 });
        await save(ctx);
      }

      const o = await h.gate(ctx, stage);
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
            nodeOf(run, loop.feedback.to).feedback = o.feedback;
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
