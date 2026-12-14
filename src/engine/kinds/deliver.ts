// 交付：手动确认，或按本次运行预先选定的方式处理。
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { attemptDir, costLine, finalAttempt, nodeOf, outputFile, recordDecision } from '../../state.ts';
import { ask, decide, pending, type KindHandler } from '../ctx.ts';

export const deliver: KindHandler = {
  subtitle: () => '',

  // 交付没有模型产出，只留一个占位，真正的动作在拍板之后
  async produce(ctx, stage, a) {
    const file = join(attemptDir(ctx.run.id, stage.id, a.n), 'deliver.json');
    await writeFile(file, JSON.stringify({ action: stage.action }));
    return { outputs: { main: file } };
  },

  async gate(ctx, stage) {
    const choice = ctx.run.decisionsByStage?.[stage.id];
    if (choice === 'finish') {
      await recordDecision(ctx.run, stage.id, 'finish', undefined, { auto: true });
      return { type: 'stop' };
    }
    const { run, ws, desk } = ctx;
    pending(ctx, stage);
    const target = await ws.targetLabel();
    const card = await ws.deliverCard();
    const source = finalAttempt(run, stage.inputs[0])!;
    // requires 里的检查都要是通过的，才给「交付」
    const ready = (stage.requires ?? []).every((r) => nodeOf(run, r.replace(/\.passed$/, '')).data.passed === true);
    const ans = await ask(ctx, stage, {
      title: card.title,
      summary: `${card.summary}\n${costLine(run)}`,
      artifacts: [{ kind: 'diff', label: '最终改动', path: outputFile(run, source, 'main') }],
      actions: [
        ...(ready ? [{ key: 'y', label: card.yes }] : []),
        { key: 'n', label: card.no },
      ],
    }, false);
    if (ans.key !== 'y') { await decide(ctx, stage, 'finish'); return { type: 'stop' }; }
    const r = await ws.deliver(`gavel: ${(run.params.request ?? '').split('\n')[0].slice(0, 60)}`);
    if (!r.ok) {
      // 没合成：不算完成，处理好之后可以再来
      desk.notice(run, 'error', r.reason);
      return { type: 'pause' };
    }
    await decide(ctx, stage, 'merged', target);
    desk.notice(run, 'ok', card.done);
    return { type: 'stop' };
  },
};
