// 拆分：一个模型只读地把需求拆成几条任务，交给后面的主笔分头做。你可以直接改清单。
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderPrompt } from '../../packs/types.ts';
import { checkTasks, overlaps, parseTasks, renderTasks, type TaskList } from '../../tasks.ts';
import { attemptDir, nodeOf, outputFile } from '../../state.ts';
import { agent, ask, decide, editCopy, goBack, humanAttempt, inputVars, nextName, pending, promptText, takeEdit, type KindHandler } from '../ctx.ts';

// 两条能同时做的任务要改同一个文件：提醒合并或排先后
const clashNote = (t: TaskList) => {
  const hit = overlaps(t);
  return hit.length ? `以下文件会被能同时进行的几条任务修改，集成时容易冲突，建议合并这几条任务或用依赖排出先后：\n${hit.map((x) => `- ${x.file}：${x.tasks.join('、')}`).join('\n')}` : undefined;
};

export const split: KindHandler = {
  subtitle: () => '1 个模型：把需求拆成可以分头做的任务',

  async produce(ctx, stage, a) {
    const dir = attemptDir(ctx.run.id, stage.id, a.n);
    const node = nodeOf(ctx.run, stage.id);
    // 附意见重拆：把上一版和意见一起给它
    const last = node.feedback ? node.attempts.findLast((x) => x.n < a.n && x.status === 'done' && 'main' in x.outputs) : undefined;
    const again = last ? `\n\n# 上一版任务清单\n\n${await readFile(outputFile(ctx.run, last, 'main'), 'utf8')}\n\n# 用户的意见（按它重新拆分）\n\n${node.feedback}` : '';
    const r = await agent(ctx, stage, a, 'split', stage.role!, {
      access: stage.access === 'none' ? 'none' : 'read',
      system: stage.system ? promptText(ctx, stage.system) : undefined,
      prompt: renderPrompt(promptText(ctx, stage.prompt!), await inputVars(ctx, stage)) + again,
      schema: ctx.pack.types.tasks.schema,
    });
    const list = r.structured as TaskList;
    checkTasks(list);
    const json = join(dir, 'tasks.json');
    const md = join(dir, 'tasks.md');
    await writeFile(json, JSON.stringify(list, null, 2));
    await writeFile(md, renderTasks(list));
    return { outputs: { main: md, json } };
  },

  async gate(ctx, stage) {
    for (;;) {
      const a = pending(ctx, stage);
      const list: TaskList = JSON.parse(await readFile(outputFile(ctx.run, a, 'json'), 'utf8'));
      const draft = await editCopy(ctx, stage, outputFile(ctx.run, a, 'main'));
      const ans = await ask(ctx, stage, {
        title: `待确认：${stage.name}（${list.tasks.length} 条任务）`,
        summary: [list.tasks.map((x) => `${x.id} ${x.title}${x.depends.length ? `（等 ${x.depends.join('、')}）` : ''}`).join('\n'), clashNote(list)].filter(Boolean).join('\n\n'),
        artifacts: [{ kind: 'markdown', label: '任务清单', path: outputFile(ctx.run, a, 'main') }],
        actions: [
          { key: 'y', label: `交给${nextName(ctx, stage)}` },
          { key: 'e', label: '编辑任务清单', input: 'edit', editPath: draft },
          { key: 'r', label: '附意见，重新拆分', input: 'text', inputPrompt: `给${stage.name}的意见` },
        ],
      });
      if (ans.key === 'y') { await decide(ctx, stage, 'approve'); return { type: 'final' }; }
      if (ans.key === 'e') {
        const text = await takeEdit(ctx, draft);
        if (text === null) continue;
        let next: TaskList;
        try { next = parseTasks(text); } catch (e: any) { ctx.desk.notice(ctx.run, 'warn', `任务清单没有改成：${e.message}`); continue; }
        await humanAttempt(ctx, stage, a, { set: { main: renderTasks(next), json: JSON.stringify(next, null, 2) } });
        await decide(ctx, stage, 'edit');
        continue;
      }
      if (ans.key === 'r') {
        if (!ans.text?.trim()) { ctx.desk.notice(ctx.run, 'warn', '未填写意见，未重新拆分'); continue; }
        await decide(ctx, stage, 'revise', ans.text);
        return { type: 'redo', feedback: ans.text };
      }
      return goBack(ctx, stage, ans);
    }
  },

  async auto(ctx, stage) {
    const list: TaskList = JSON.parse(await readFile(outputFile(ctx.run, pending(ctx, stage), 'json'), 'utf8'));
    return { outcome: { type: 'final' }, issue: clashNote(list) };
  },
};
