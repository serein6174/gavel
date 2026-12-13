// 逐项复核：另一个模型只读地检查改动，每条结论给证据；可以跑命令，但不许留下痕迹。
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readDocText } from '../../doc-text.ts';
import { renderPrompt } from '../../packs/types.ts';
import { attemptDir, iterOf, outputFile } from '../../state.ts';
import { addTodo } from '../../todos.ts';
import { agent, alignWorkspace, ask, decide, feedbackLoop, goBack, inputVars, pending, promptText, read, restoreWorkspace, stageById, typeOf, type KindHandler } from '../ctx.ts';

export const verify: KindHandler = {
  subtitle: () => '1 个模型：逐项审查，向我汇报',

  async produce(ctx, stage, a) {
    const { run, ws } = ctx;
    const type = typeOf(ctx, stage);
    const dir = attemptDir(run.id, stage.id, a.n);
    const canRun = stage.access === 'read+run';
    const head = await alignWorkspace(ctx, stage);
    // 改过的文本文件原文，写文档时直接给复核看成稿
    const texts: string[] = [];
    let size = 0;
    for (const f of ctx.pack.preview ? (await ws.changedFiles()).filter(ctx.pack.preview) : []) {
      const body = await readDocText(join(ws.workPath(), f));
      if ((size += body.length) > 200_000) { texts.push(`## ${f}\n（太长，没有放进来，请直接读文件）`); continue; }
      texts.push(`## ${f}\n${body}`);
    }
    const vars = { ...(await inputVars(ctx, stage)), base: ws.ref.baseSha, files: texts.join('\n\n') || '（没有改动任何文档）' };
    const r = await agent(ctx, stage, a, `verify-${a.n}`, stage.role!, {
      // 要能跑测试就得给写权限；跑完把它留下的任何痕迹清掉
      access: canRun ? 'write' : 'read',
      inWorkspace: true,
      // 复核可以跑命令，但不许改文件（对走接口的模型，我们直接不给它写文件的工具）
      noFileWrites: true,
      system: stage.system ? promptText(ctx, stage.system) : undefined,
      prompt: renderPrompt(promptText(ctx, stage.prompt!), vars),
      schema: type.schema,
    });
    if (canRun) await restoreWorkspace(ctx, stage, head);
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
          v.verdict === 'pass'
          ? { key: 'y', label: '接受' }
          : { key: 'y', label: `仍然接受（忽略${stage.name}意见）`, reasons: ['问题不成立', '问题太小，不值得修', '之后再修', '其他'] },
          ...(target ? [{
            key: 'f',
            label: `带问题打回${target.name}修复${rounds >= loop!.max ? `（已循环 ${rounds} 轮）` : ''}`,
            input: 'issues' as const,
            inputPrompt: `补充给${target.name}的意见（可留空）`,
          }] : []),
          ...(v.issues?.length ? [{ key: 't', label: '把问题留作待办（这次不修）', input: 'issues' as const, inputPrompt: '勾选要留下的问题；这里不用填' }] : []),
        ],
      });
      if (ans.key === 'y') { await decide(ctx, stage, 'accept', undefined, ans.reason); return { type: 'passed', value: true }; }
      if (ans.key === 't') {
        // 每条问题记成一条待办，以后单独跑；记完回到这张卡，接着决定这次怎么办
        const picked: string[] = ans.issues ?? v.issues;
        for (const text of picked) await addTodo({ text, repo: ctx.ws.ref.repo, templateId: 'quick', source: { runId: ctx.run.id, stage: stage.id } });
        if (picked.length) {
          await decide(ctx, stage, 'to-todo', picked.join('\n'));
          ctx.desk.notice(ctx.run, 'ok', `已留作待办 ${picked.length} 条`);
        }
        continue;
      }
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

  async auto(ctx, stage) {
    const v = JSON.parse(await read(outputFile(ctx.run, pending(ctx, stage), 'main')));
    if (v.verdict === 'pass') return { outcome: { type: 'passed', value: true } };
    const issues: string[] = v.issues ?? [];
    const feedback = issues.length ? issues.map((x, i) => `${i + 1}. ${x}`).join('\n') : String(v.summary ?? '复核没有通过');
    // 不在循环里就没处打回，只能叫人
    return { outcome: { type: 'passed', value: false, feedback }, issue: `${stage.name}没有通过：${v.summary ?? ''}`, must: !feedbackLoop(ctx, stage) };
  },
};
