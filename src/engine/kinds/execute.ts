// 执行：一个模型在工作区里按输入动手改，每次尝试结束存成一个版本。
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderPrompt } from '../../packs/types.ts';
import { attemptDir, nodeOf, outputFile } from '../../state.ts';
import { agent, ask, decide, editCopy, goBack, humanAttempt, inputVars, nextName, pending, promptText, read, takeEdit, type KindHandler } from '../ctx.ts';

export const execute: KindHandler = {
  subtitle: () => '1 个模型：按定稿方案执行',

  async produce(ctx, stage, a) {
    const { run, ws, desk } = ctx;
    const node = nodeOf(run, stage.id);
    const dir = attemptDir(run.id, stage.id, a.n);
    // 执行日志一轮轮往下接，复核看得到全过程；第几轮就看日志里已经记了几轮
    const last = node.attempts.findLast((x) => x.n < a.n && x.status === 'done' && 'log' in x.outputs);
    const before = last ? await read(outputFile(run, last, 'log')) : '';
    const round = (before.match(/^# 第 \d+ 轮/gm)?.length ?? 0) + 1;
    await ws.ensure();

    let prompt: string;
    let resume: string | undefined;
    if (node.feedback) {
      // 在上一版基础上修，续接同一会话，保留上下文；上次被打断留下的半成品先清掉
      if (!(await ws.isClean())) await ws.resetTo(await ws.head());
      prompt = renderPrompt(promptText(ctx, stage.fix!), { feedback: node.feedback });
      resume = node.session;
    } else {
      await ws.resetTo(ws.ref.baseSha);
      prompt = renderPrompt(promptText(ctx, stage.prompt!), await inputVars(ctx, stage));
    }
    desk.notice(run, 'info', ws.describe());
    const r = await agent(ctx, stage, a, `exec-${round}`, stage.role!, {
      access: 'write', system: stage.system ? promptText(ctx, stage.system) : undefined, prompt, resume,
    });
    node.session = r.sessionId;
    const committed = await ws.commit(`gavel: ${stage.name}第 ${round} 轮`);
    if (!committed) desk.notice(run, 'warn', '本轮没有产生改动');
    a.meta = { changed: !!committed };

    const log = join(dir, 'exec-log.md');
    await writeFile(log, `${before}\n\n# 第 ${round} 轮${node.feedback ? '（修复复核问题）' : ''}\n\n${r.text}\n`);
    const patch = join(dir, ctx.pack.types.changeset.file);
    await writeFile(patch, await ws.diff());
    // 改动集的哈希就是版本号
    return { outputs: { main: { file: patch, hash: await ws.head() }, log }, sessionId: r.sessionId };
  },

  async gate(ctx, stage) {
    for (;;) {
      const a = pending(ctx, stage);
      const previews = ctx.pack.preview ? (await ctx.ws.changedFiles()).filter(ctx.pack.preview).slice(0, 4) : [];
      // 纯文本的文稿可以由你直接改（docx 这类改不了）；改的是一份草稿，确认后才写回工作区
      const editable = previews.filter((f) => /\.(md|markdown|txt)$/i.test(f));
      const drafts = await Promise.all(editable.map((f) => editCopy(ctx, stage, join(ctx.ws.workPath(), f))));
      const ans = await ask(ctx, stage, {
        title: `拍板：${stage.name}产出`,
        summary: '改动统计：\n' + ((await ctx.ws.diffStat()) || '（无改动）'),
        artifacts: [
          // 写文档时把成稿本身摆在最前面，比看差异舒服
          ...previews.map((f) => ({ kind: 'markdown' as const, label: f, path: join(ctx.ws.workPath(), f) })),
          { kind: 'diff', label: '完整改动', path: outputFile(ctx.run, a, 'main') },
          { kind: 'markdown', label: '执行日志', path: outputFile(ctx.run, a, 'log') },
        ],
        actions: [
          { key: 'y', label: `交给${nextName(ctx, stage)}` },
          ...editable.map((f, i) => ({ key: `e${i}`, label: editable.length > 1 ? `我来改 ${f}` : '我来改一下', input: 'edit' as const, editPath: drafts[i] })),
          { key: 'r', label: '附意见，在当前基础上继续改', input: 'text', inputPrompt: `给${stage.name}的修改意见` },
          { key: 'x', label: '推倒重来（回到基线重新实现）', danger: true },
        ],
      });
      if (/^e\d+$/.test(ans.key)) {
        const i = Number(ans.key.slice(1));
        const text = await takeEdit(ctx, drafts[i]);
        if (text === null) continue;
        // 你的修改写回工作区，存成一个版本；这次产出换成带着你修改的那一版
        await writeFile(join(ctx.ws.workPath(), editable[i]), text);
        if (!(await ctx.ws.commit(`gavel: 人工修改 ${editable[i]}`))) continue;
        await humanAttempt(ctx, stage, a, { set: { main: await ctx.ws.diff() }, hashes: { main: await ctx.ws.head() } });
        await decide(ctx, stage, 'edit', editable[i]);
        continue;
      }
      if (ans.key === 'y') { await decide(ctx, stage, 'approve'); return { type: 'final' }; }
      if (ans.key === 'r') {
        // 空意见会被当成从头重来，白丢一版
        if (!ans.text?.trim()) { ctx.desk.notice(ctx.run, 'warn', '没有写修改意见，没有重跑'); continue; }
        await decide(ctx, stage, 'revise', ans.text);
        return { type: 'redo', feedback: ans.text };
      }
      if (ans.key === 'x') { await decide(ctx, stage, 'restart'); return { type: 'redo', fresh: true }; }
      return goBack(ctx, stage, ans);
    }
  },

  async auto(ctx, stage) {
    // 看这一轮有没有改东西，而不是看相对基线的累计改动：修复轮什么都没改也要算状况
    const unchanged = pending(ctx, stage).meta?.changed === false;
    return { outcome: { type: 'final' }, issue: unchanged ? `${stage.name}这一轮没有产生任何改动` : undefined };
  },
};
