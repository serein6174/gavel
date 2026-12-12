// 交付：把工作区里的成果合并出去。这一步永远要人拍板。
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { attemptDir, finalAttempt, nodeOf, outputFile } from '../../state.ts';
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
    const { run, ws, desk } = ctx;
    pending(ctx, stage);
    const target = await ws.targetLabel();
    const source = finalAttempt(run, stage.inputs[0])!;
    // requires 里的复核都要是通过的，才给「合并」
    const ready = (stage.requires ?? []).every((r) => nodeOf(run, r.replace(/\.passed$/, '')).data.passed === true);
    const ans = await ask(ctx, stage, {
      title: `合并到仓库当前分支 ${target}？`,
      summary: `分支：${ws.ref.branch}\n工作区：${ws.workPath()}\n累计花费（仅 claude 有统计）：$${run.costUsd.toFixed(2)}`,
      artifacts: [{ kind: 'diff', label: '最终改动', path: outputFile(run, source, 'main') }],
      actions: [
        ...(ready ? [{ key: 'y', label: `合并（${ws.deliverHint()}）` }] : []),
        { key: 'n', label: '先不合并，我自己处理' },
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
    desk.notice(run, 'ok', `已合并。${ws.cleanupHint()}`);
    return { type: 'stop' };
  },
};
