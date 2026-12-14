// 对话：人和一个模型多轮讨论，定下来后由模型浓缩成一份文档。
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderPrompt } from '../../packs/types.ts';
import { attemptDir, nodeOf, outputFile } from '../../state.ts';
import { agent, ask, decide, editCopy, goBack, humanAttempt, inputVars, nextName, pending, promptText, read, save, stageDirOf, takeEdit, typeOf, type KindHandler } from '../ctx.ts';

export const chat: KindHandler = {
  subtitle: () => '你 + 1 个模型：共同讨论并确定方向',

  async produce(ctx, stage, a) {
    const { run, desk } = ctx;
    const node = nodeOf(run, stage.id);
    const type = typeOf(ctx, stage);
    const access = stage.access === 'none' ? 'none' : 'read';
    // 对话记录跟着积木走，不跟着某一次尝试：回去继续聊时接着写
    await mkdir(stageDirOf(ctx, stage), { recursive: true });
    const transcript = join(stageDirOf(ctx, stage), 'chat.md');
    const log = (who: string, text: string) => appendFile(transcript, `\n## ${who}\n\n${text}\n`);
    const system = promptText(ctx, stage.system!);
    const context = async () => {
      if (node.session) return system;
      const history = (await read(transcript).catch(() => '')).trim().slice(-24_000);
      return history ? `${system}\n\n以下是已记录的对话，请在此基础上继续。\n\n${history}` : system;
    };

    // 第一次进来，把输入当作开场白；之前聊过就接着聊，但上游内容变了要告诉模型
    const vars = await inputVars(ctx, stage);
    const opening = stage.inputs.length === 1 ? vars.input1 : vars.inputs;
    const choice = run.decisionsByStage?.[stage.id];
    const unattended = choice === 'auto' || choice === 'on-issue';
    let msg: string | null | undefined;
    if (node.data.opening === undefined && !node.session) msg = opening;
    else if (node.data.opening !== undefined && node.data.opening !== opening) msg = `前面的内容有更新，请以这一份为准：\n\n${opening}`;
    else desk.notice(run, 'info', '（继续之前的对话）');
    node.data.opening = opening;
    while (!unattended) {
      if (msg) {
        // 先取已有的记录再记下这句：没有会话时记录放进系统提示，这句本身作为正文，不能重复
        const system = await context();
        await log('我', msg);
        const r = await agent(ctx, stage, a, 'chat', stage.role!, { access, system, prompt: msg, resume: node.session });
        node.session = r.sessionId;
        await save(ctx);
        await log('模型', r.text);
        desk.chatReply(run, r.text);
      }
      msg = await desk.chatInput(run);
      if (msg === null) break;
      if (!msg.trim()) { msg = undefined; continue; }
    }

    const finalize = renderPrompt(promptText(ctx, stage.finalize!), {});
    const r = await agent(ctx, stage, a, 'finalize', stage.role!, {
      access: 'none',
      system: unattended ? system : node.session ? undefined : await context(),
      prompt: unattended
        ? `用户选择直接从现有需求生成简报。没有一起讨论的阶段，只把需求明确给出的决定写成已确认事项。\n\n## 需求\n${opening}\n\n${finalize}`
        : finalize,
      schema: type.schema,
      resume: unattended ? undefined : node.session,
    });
    const file = join(attemptDir(run.id, stage.id, a.n), type.file);
    await writeFile(file, type.schema && type.render ? type.render(r.structured) : r.text);
    return { outputs: { main: file }, sessionId: node.session };
  },

  async gate(ctx, stage) {
    const type = typeOf(ctx, stage);
    for (;;) {
      const a = pending(ctx, stage);
      const file = outputFile(ctx.run, a, 'main');
      const draft = await editCopy(ctx, stage, file);
      const ans = await ask(ctx, stage, {
        title: `待确认：${type.label}`,
        summary: await read(file),
        artifacts: [{ kind: 'markdown', label: type.label, path: file }],
        actions: [
          { key: 'y', label: `通过，进入${nextName(ctx, stage)}` },
          { key: 'e', label: `编辑${type.short ?? type.label}`, input: 'edit', editPath: draft },
          { key: 'c', label: '继续对话后重新生成' },
        ],
      });
      if (ans.key === 'y') { await decide(ctx, stage, 'approve'); return { type: 'final' }; }
      if (ans.key === 'e') {
        const text = await takeEdit(ctx, draft);
        if (text !== null) { await humanAttempt(ctx, stage, a, { set: { main: text } }); await decide(ctx, stage, 'edit'); }
        continue;
      }
      if (ans.key === 'c') { await decide(ctx, stage, 'continue-chat'); return { type: 'redo' }; }
      return goBack(ctx, stage, ans);
    }
  },

  // 对话本身就有你在场；不想再看一遍浓缩结果时可以设成自动
  auto: async () => ({ outcome: { type: 'final' } }),
};
