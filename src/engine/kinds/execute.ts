// 执行：一个模型在工作区里按输入动手改，每次尝试结束存成一个版本。
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderPrompt } from '../../packs/types.ts';
import { attemptDir, nodeOf, outputFile } from '../../state.ts';
import { checkPage, describeCheck } from '../../page-check.ts';
import { readFile } from 'node:fs/promises';
import { agent, ask, decide, editCopy, goBack, humanAttempt, inputVars, nextName, pending, promptText, read, takeEdit, type KindHandler } from '../ctx.ts';
import { runSubtasks, splitDataOf, STATUS_TEXT, taskListOf } from '../subtasks.ts';

// 修复轮的规矩，不管模板用的是哪份提示词都带上
const FIX_RULES = `

## 修复规则
- 动手前先想清楚：复核为什么判不通过，要补上的到底是什么。
- 不要靠放弃或弱化原定要求来过关（比如把论点改弱、把功能砍掉、把被指出问题的内容直接删掉）。改完之后仍然要满足最初的要求。
- 如果你判断在现有约束下（篇幅、材料、范围等）无法同时满足原定要求和复核意见：不要修改任何文件，回复的第一行只写「${'【需要决定】'}」，然后说明卡在哪里，并给出两三个可供用户选择的处理办法和各自的代价。`;

const STUCK_RULES = `
- 这一轮有连续没通过的项。先在回复里写清楚：前几轮的修法为什么没有被接受；两三种和之前不同的修法；你选哪一种、为什么。然后再动手，而且只修这几项。`;

const BLOCKED = /^\s*【需要决定】/;

export const execute: KindHandler = {
  subtitle: (_ctx, stage) => (stage.split ? `按任务清单分头做，同时最多 ${stage.parallel ?? 3} 条，每条单独复核后集成` : '1 个模型：按定稿方案执行'),

  async produce(ctx, stage, a) {
    const { run, ws, desk } = ctx;
    const node = nodeOf(run, stage.id);
    const dir = attemptDir(run.id, stage.id, a.n);
    // 执行日志一轮轮往下接，复核看得到全过程；第几轮就看日志里已经记了几轮
    const last = node.attempts.findLast((x) => x.n < a.n && x.status === 'done' && 'log' in x.outputs);
    const before = last ? await read(outputFile(run, last, 'log')) : '';
    const round = (before.match(/^# 第 \d+ 轮/gm)?.length ?? 0) + 1;
    await ws.ensure();

    // 拆分并行：第一次做、接着做、或只重做打回的几条；整体复核退回的问题仍走下面的整体修复
    const redo = splitDataOf(ctx, stage)?.redo;
    if (stage.split && (!node.feedback || redo?.length)) {
      desk.notice(run, 'info', ws.describe());
      const summary = await runSubtasks(ctx, stage, a, redo?.length ? { only: redo, feedback: node.feedback } : {});
      const log = join(dir, 'exec-log.md');
      await writeFile(log, `${before}\n\n# 第 ${round} 轮${redo?.length ? `（重做 ${redo.join('、')}）` : '（拆分并行）'}\n\n${summary}\n`);
      const patch = join(dir, ctx.pack.types.changeset.file);
      await writeFile(patch, await ws.diff());
      a.meta = { changed: (await ws.head()) !== ws.ref.baseSha };
      return { outputs: { main: { file: patch, hash: await ws.head() }, log } };
    }

    let prompt: string;
    let resume: string | undefined;
    let role = stage.role!;
    if (node.feedback) {
      // 在上一版基础上修，续接同一会话，保留上下文；上次被打断留下的半成品先清掉
      if (!(await ws.isClean())) await ws.resetTo(await ws.head());
      prompt = renderPrompt(promptText(ctx, stage.fix!), { feedback: node.feedback }) + FIX_RULES + (node.feedback.startsWith('## 连续没有通过的项') ? STUCK_RULES : '');
      if (node.fixRole) role = node.fixRole;
      else resume = node.session;
      if (!resume) {
        // 换人修：新来的模型没有前面的上下文，把任务的输入一起交给它
        const handoff = node.fixRole
          ? '你接手一份别人做到一半的工作：前面的人连续几轮都没能修好下面的问题，现在换你来。当前目录里是他留下的版本，在它的基础上改。'
          : '请在当前工作区的版本上继续修改。';
        prompt = `${handoff}\n\n# 这份工作最初的输入\n\n${(await inputVars(ctx, stage)).inputs ?? ''}\n\n# 要你做的\n\n${prompt}`;
        if (node.fixRole) desk.notice(run, 'info', `同一项连续未通过，这一轮换「${ctx.t.roles[role]?.label ?? role}」（${run.roles[role]}）来修`);
      }
    } else {
      await ws.resetTo(ws.ref.baseSha);
      prompt = renderPrompt(promptText(ctx, stage.prompt!), await inputVars(ctx, stage));
    }
    desk.notice(run, 'info', ws.describe());
    const r = await agent(ctx, stage, a, `exec-${round}`, role, {
      access: 'write', system: stage.system ? promptText(ctx, stage.system) : undefined, prompt, resume,
    });
    // 换人修的那一轮不接管会话：之后主笔再修，续接的还是它自己的
    const own = role === stage.role;
    if (own) node.session = r.sessionId;
    const committed = await ws.commit(`gavel: ${stage.name}第 ${round} 轮`);
    if (!committed && !BLOCKED.test(r.text)) desk.notice(run, 'warn', '本轮没有产生改动');
    // 主笔认为修不了、要用户先做决定：它没有改文件，回复以约定的标记开头
    const blocked = !!node.feedback && !committed && BLOCKED.test(r.text);
    a.meta = { changed: !!committed, ...(blocked ? { blocked: r.text.replace(BLOCKED, '').trim().slice(0, 6000) } : {}) };

    // 真实环境验收（新建时勾选了才做）：在隐藏的浏览器里打开成品页面，结果给复核当证据，截图给用户看
    let pageReport: string | undefined;
    if (run.pageCheck) {
      const checked = await checkPage(ws.workPath(), dir);
      const text = checked.ok ? describeCheck(checked.entry.slice(ws.workPath().length + 1), checked.result) : `真实环境验收没有做成：${checked.reason}。`;
      // 给人看的那份带截图（图直接嵌在文档里），给模型的只有文字
      const shots = checked.ok ? await Promise.all(checked.result.views.map(async (v) => `### ${v.name}（${v.width}px）\n\n![${v.name}](data:image/png;base64,${(await readFile(v.file)).toString('base64')})`)) : [];
      pageReport = join(dir, 'page-check.md');
      await writeFile(pageReport, `# 真实环境验收\n\n${text}\n\n${shots.join('\n\n')}\n`);
      await writeFile(join(dir, 'page-check.txt'), text);
      a.meta = { ...a.meta, pageCheck: text };
      desk.notice(run, checked.ok && !checked.result.errors.length && !checked.result.views.some((v) => v.overflow) ? 'ok' : 'warn', checked.ok ? `真实环境验收：控制台报错 ${checked.result.errors.length} 条${checked.result.views.filter((v) => v.overflow).map((v) => `，${v.name}宽度有横向溢出`).join('')}` : text);
    }

    const log = join(dir, 'exec-log.md');
    await writeFile(log, `${before}\n\n# 第 ${round} 轮${node.feedback ? '（修复复核问题）' : ''}\n\n${r.text}\n`);
    const patch = join(dir, ctx.pack.types.changeset.file);
    await writeFile(patch, await ws.diff());
    // 改动集的哈希就是版本号
    return { outputs: { main: { file: patch, hash: await ws.head() }, log, ...(pageReport ? { page: pageReport } : {}) }, sessionId: own ? r.sessionId : node.session };
  },

  async gate(ctx, stage) {
    for (;;) {
      const a = pending(ctx, stage);
      const blocked = typeof a.meta?.blocked === 'string' ? a.meta.blocked : undefined;
      const previews = ctx.pack.preview ? (await ctx.ws.changedFiles()).filter(ctx.pack.preview).slice(0, 4) : [];
      // 纯文本的文稿可以由你直接改（docx 这类改不了）；改的是一份草稿，确认后才写回工作区
      const editable = previews.filter((f) => /\.(md|markdown|txt)$/i.test(f));
      const drafts = await Promise.all(editable.map((f) => editCopy(ctx, stage, join(ctx.ws.workPath(), f))));
      // 拆分并行：列出每条任务的结果，可以只打回其中几条
      const split = stage.split ? splitDataOf(ctx, stage) : undefined;
      const tasks = split ? (await taskListOf(ctx, stage)).tasks : [];
      const taskLine = (t: { id: string; title: string }) => `${t.id} ${t.title}（${STATUS_TEXT[split!.tasks[t.id]?.status ?? 'waiting']}）`;
      const ans = await ask(ctx, stage, {
        title: blocked ? `待确认：${stage.name}无法按要求修复，需要你决定` : `待确认：${stage.name}产出`,
        summary: blocked ? `${stage.name}没有修改任何内容，原因如下。\n\n${blocked}`
          : (split ? `任务：\n${tasks.map(taskLine).join('\n')}\n\n` : '') + '改动统计：\n' + ((await ctx.ws.diffStat()) || '（无改动）'),
        ...(split ? { issues: tasks.map(taskLine) } : {}),
        artifacts: [
          // 写文档时把成稿本身摆在最前面，比看差异舒服
          ...previews.map((f) => ({ kind: 'markdown' as const, label: f, path: join(ctx.ws.workPath(), f) })),
          ...('page' in a.outputs ? [{ kind: 'markdown' as const, label: '真实环境验收', path: outputFile(ctx.run, a, 'page') }] : []),
          { kind: 'diff', label: '完整改动', path: outputFile(ctx.run, a, 'main') },
          { kind: 'markdown', label: '执行日志', path: outputFile(ctx.run, a, 'log') },
        ],
        actions: [
          { key: 'y', label: blocked ? `保持现状，交给${nextName(ctx, stage)}` : `交给${nextName(ctx, stage)}` },
          ...editable.map((f, i) => ({ key: `e${i}`, label: editable.length > 1 ? `编辑 ${f}` : '编辑文稿', input: 'edit' as const, editPath: drafts[i] })),
          ...(split ? [{ key: 'k', label: '打回指定任务', input: 'issues' as const, inputPrompt: '给这几条任务主笔的意见（可留空，默认按它们最近一次复核的问题修）' }] : []),
          { key: 'r', label: blocked ? '给出决定，继续修改' : split ? '附意见，整体修改' : '附意见，继续修改', input: 'text', inputPrompt: blocked ? `告诉${stage.name}按哪个办法处理` : `给${stage.name}的修改意见` },
          { key: 'x', label: '放弃改动，重新实现', danger: true },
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
        if (!ans.text?.trim()) { ctx.desk.notice(ctx.run, 'warn', '未填写修改意见，未重新运行'); continue; }
        await decide(ctx, stage, 'revise', ans.text);
        return { type: 'redo', feedback: ans.text };
      }
      if (ans.key === 'k' && split) {
        const ids = (ans.issues ?? []).map((x) => x.split(' ')[0]).filter((id) => split.tasks[id]);
        if (!ids.length) { ctx.desk.notice(ctx.run, 'warn', '未选择要打回的任务'); continue; }
        split.redo = ids;
        await decide(ctx, stage, 'send-back-tasks', `${ids.join('、')}${ans.text?.trim() ? `：${ans.text.trim()}` : ''}`);
        return { type: 'redo', feedback: ans.text?.trim() || `重做 ${ids.join('、')}` };
      }
      if (ans.key === 'x') {
        // 拆分并行的进度一起丢掉，从头做
        if (split) delete nodeOf(ctx.run, stage.id).data.split;
        await decide(ctx, stage, 'restart');
        return { type: 'redo', fresh: true };
      }
      return goBack(ctx, stage, ans);
    }
  },

  async auto(ctx, stage) {
    // 看这一轮有没有改东西，而不是看相对基线的累计改动：修复轮什么都没改也要算状况
    const meta = pending(ctx, stage).meta;
    const left = stage.split ? Object.entries(splitDataOf(ctx, stage)?.tasks ?? {}).filter(([, s]) => s.status !== 'integrated') : [];
    if (left.length) return { outcome: { type: 'final' }, issue: `有 ${left.length} 条任务没有做成：${left.map(([id, s]) => `${id}（${STATUS_TEXT[s.status]}）`).join('、')}`, must: true };
    if (meta?.blocked) return { outcome: { type: 'final' }, issue: `${stage.name}认为无法按要求修复，需要你决定`, must: true };
    const unchanged = meta?.changed === false;
    return { outcome: { type: 'final' }, issue: unchanged ? `${stage.name}本轮没有产生任何改动` : undefined };
  },
};
