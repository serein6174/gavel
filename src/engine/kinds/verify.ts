// 逐项复核：另一个模型只读地检查改动，每条结论给证据；可以跑命令，但不许留下痕迹。
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderPrompt } from '../../packs/types.ts';
import { attemptDir, finalAttempt, iterOf, outputFile } from '../../state.ts';
import type { LoopSpec, StageSpec } from '../../template/types.ts';
import { loopsOf } from '../../template/validate.ts';
import { agent, ask, decide, goBack, inputVars, pending, promptText, read, stageById, typeOf, type Ctx, type KindHandler } from '../ctx.ts';

// 这块复核的问题清单会交给哪个循环（由内到外找第一个把它列在 feedback.from 里的）
export function feedbackLoop(ctx: Ctx, stage: StageSpec): LoopSpec | undefined {
  return loopsOf(ctx.t, stage.id).findLast((l) => l.feedback.from.includes(stage.id));
}

export const verify: KindHandler = {
  subtitle: () => '1 个模型：逐项审查，向我汇报',

  async produce(ctx, stage, a) {
    const { run, ws, desk } = ctx;
    const type = typeOf(ctx, stage);
    const dir = attemptDir(run.id, stage.id, a.n);
    const canRun = stage.access === 'read+run';
    await ws.ensure();
    // 工作区对齐到要复核的那个版本：上次复核被打断留下的文件或提交不能混进来
    const change = stage.inputs.map((r) => finalAttempt(run, r)).find((x) => x && /^[0-9a-f]{40}$/.test(x.outputs.main?.hash ?? ''));
    if (change && (!(await ws.isClean()) || (await ws.head()) !== change.outputs.main.hash)) await ws.resetTo(change.outputs.main.hash);
    const head = await ws.head();
    const vars = { ...(await inputVars(ctx, stage)), base: ws.ref.baseSha };
    const r = await agent(ctx, stage, a, `verify-${a.n}`, stage.role!, {
      // 要能跑测试就得给写权限；跑完把它留下的任何痕迹清掉
      access: canRun ? 'write' : 'read',
      inWorkspace: true,
      system: stage.system ? promptText(ctx, stage.system) : undefined,
      prompt: renderPrompt(promptText(ctx, stage.prompt!), vars),
      schema: type.schema,
    });
    if (canRun && (!(await ws.isClean()) || (await ws.head()) !== head)) {
      desk.notice(run, 'warn', `${stage.name}过程中工作区被改动，已还原`);
      await ws.resetTo(head);
    }
    const json = join(dir, type.file);
    const report = join(dir, type.file.replace(/\.json$/, '.md'));
    await writeFile(json, JSON.stringify(r.structured, null, 2));
    await writeFile(report, type.render!(r.structured));
    return { outputs: { main: json, report } };
  },

  async gate(ctx, stage) {
    const type = typeOf(ctx, stage);
    const a = pending(ctx, stage);
    const json = outputFile(ctx.run, a, 'main');
    const v = JSON.parse(await read(json));
    const loop = feedbackLoop(ctx, stage);
    const target = loop && stageById(ctx, loop.feedback.to);
    const rounds = loop ? iterOf(ctx.run, loop.loop) : 0;
    for (;;) {
      const ans = await ask(ctx, stage, {
        title: `拍板：${stage.name}结论`,
        artifacts: [{ kind: 'verify', label: type.label, json, md: outputFile(ctx.run, a, 'report') }],
        issues: v.issues,
        actions: [
          { key: 'y', label: v.verdict === 'pass' ? '接受' : `仍然接受（忽略${stage.name}意见）` },
          ...(target ? [{
            key: 'f',
            label: `带问题打回${target.name}修复${rounds >= loop!.max ? `（已循环 ${rounds} 轮）` : ''}`,
            input: 'issues' as const,
            inputPrompt: `补充给${target.name}的意见（可留空）`,
          }] : []),
        ],
      });
      if (ans.key === 'y') { await decide(ctx, stage, 'accept'); return { type: 'passed', value: true }; }
      if (ans.key === 'f') {
        const picked: string[] = ans.issues ?? v.issues;
        const feedback = [...picked.map((x, i) => `${i + 1}. ${x}`), ans.text?.trim() && `补充：${ans.text}`].filter(Boolean).join('\n');
        // 没有任何要修的内容就打回，执行积木会当成从头重来，白丢一版
        if (!feedback) { ctx.desk.notice(ctx.run, 'warn', '没有选要修复的问题，也没有补充意见，没有打回'); continue; }
        await decide(ctx, stage, 'send-back', feedback);
        return { type: 'passed', value: false, feedback };
      }
      return goBack(ctx, stage, ans);
    }
  },
};
