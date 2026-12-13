// 逐项复核：另一个模型只读地检查改动，每条结论给证据；可以跑命令，但不许留下痕迹。
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readDocText } from '../../doc-text.ts';
import { renderPrompt } from '../../packs/types.ts';
import { attemptDir, finalAttempt, iterOf, nodeOf, outputFile, type Attempt } from '../../state.ts';
import { order } from '../../template/validate.ts';
import { addTodo } from '../../todos.ts';
import { agent, alignWorkspace, ask, decide, feedbackLoop, goBack, inputVars, pending, promptText, read, restoreWorkspace, stageById, typeOf, type Ctx, type KindHandler } from '../ctx.ts';
import type { StageSpec } from '../../template/types.ts';

// 编号在各轮之间对得上的项（简报的要求、方案的步骤）。复核自己临时编的 F1、X1 每轮指的不是同一件事，不算
const stableId = (id: unknown) => typeof id === 'string' && !/^[FX]\d/i.test(id);

// 到这一次为止，各项已经连续几轮没通过（只列连续两轮以上的）
async function repeats(ctx: Ctx, stage: StageSpec, a: Attempt): Promise<{ id: string; title: string; rounds: number }[]> {
  const past = nodeOf(ctx.run, stage.id).attempts.filter((x) => x.n <= a.n && x.status === 'done' && 'main' in x.outputs && x.by !== 'human').sort((x, y) => y.n - x.n);
  const reports: any[] = [];
  for (const x of past) { try { reports.push(JSON.parse(await read(outputFile(ctx.run, x, 'main')))); } catch { break; } }
  const failed = (v: any) => new Map<string, string>((v?.items ?? []).filter((i: any) => i.status === 'fail' && stableId(i.id)).map((i: any) => [i.id, String(i.title ?? '')]));
  const out: { id: string; title: string; rounds: number }[] = [];
  for (const [id, title] of failed(reports[0])) {
    let rounds = 1;
    while (rounds < reports.length && failed(reports[rounds]).has(id)) rounds += 1;
    if (rounds >= 2) out.push({ id, title, rounds });
  }
  return out;
}

// 交给主笔的修复说明：不只是一行行的要求，还带上复核判不通过的原话；有连续没过的项时，这一轮只修它们
function fixBrief(v: any, picked: string[], extra: string | undefined, stuck: { id: string; title: string; rounds: number }[]): string {
  const fails: any[] = (v.items ?? []).filter((i: any) => i.status === 'fail');
  const reason = (i: any) => `- ${i.id}　${i.title}\n  ${String(i.evidence ?? '').replace(/\n/g, '\n  ')}`;
  const parts: string[] = [];
  if (stuck.length) {
    const ids = new Set(stuck.map((s) => s.id));
    parts.push(`## 连续没有通过的项：本轮只修这几项\n\n${stuck.map((s) => `- ${s.id}　${s.title}（已连续 ${s.rounds} 轮未通过）`).join('\n')}\n\n前几轮对它们的修改都没有被复核接受，说明之前的修法不对路。其余问题这一轮先不动。`);
    parts.push(`## 复核判这几项不通过的原话\n\n${fails.filter((i) => ids.has(i.id)).map(reason).join('\n')}`);
    const others = fails.filter((i) => !ids.has(i.id));
    if (others.length) parts.push(`## 其余未通过的项（供参考，可能和上面是同一个根源）\n\n${others.map(reason).join('\n')}`);
  } else if (fails.length) {
    parts.push(`## 复核判不通过的项和原话\n\n${fails.map(reason).join('\n')}`);
  }
  if (picked.length) parts.push(`## ${stuck.length ? '复核提出的全部修改要求（本轮只做和上面几项有关的）' : '修改要求'}\n\n${picked.map((x, i) => `${i + 1}. ${x}`).join('\n')}`);
  if (extra?.trim()) parts.push(`## 用户补充\n\n${extra.trim()}`);
  return parts.join('\n\n');
}

export const verify: KindHandler = {
  subtitle: () => '1 个模型：逐项审查并汇报',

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
    const vars: Record<string, string> = { ...(await inputVars(ctx, stage)), base: ws.ref.baseSha, files: texts.join('\n\n') || '（没有改动任何文档）' };
    // 主笔那一步做过真实环境验收的话，结果交给复核当证据
    const exec = order(ctx.t).filter((s) => s.kind === 'execute').map((s) => finalAttempt(run, s.id)).find((x) => typeof x?.meta?.pageCheck === 'string');
    if (exec) vars.inputs = `${vars.inputs}\n\n## 真实环境验收的结果\n${exec.meta!.pageCheck}`;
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
    const stuck = v.verdict === 'pass' ? [] : await repeats(ctx, stage, a);
    const other = stuck.length && loop?.feedback.escalate && ctx.run.roles[loop.feedback.escalate] ? ctx.t.roles[loop.feedback.escalate]?.label ?? loop.feedback.escalate : undefined;
    for (;;) {
      const ans = await ask(ctx, stage, {
        title: `待确认：${stage.name}结论`,
        summary: stuck.length ? `连续未通过：${stuck.map((s) => `${s.id}（${s.rounds} 轮）`).join('、')}。再退回时，这一轮只修这几项${other ? `，并换「${other}」的模型来修` : ''}。` : undefined,
        artifacts: [{ kind: 'verify', label: type.label, json, md: outputFile(ctx.run, a, 'report') }],
        issues: v.issues,
        actions: [
          v.verdict === 'pass'
          ? { key: 'y', label: '接受' }
          : { key: 'y', label: `仍然接受（忽略${stage.name}意见）`, reasons: ['问题不成立', '问题太小，不值得修', '之后再修', '其他'] },
          ...(target ? [{
            key: 'f',
            label: `退回${target.name}修复${rounds >= loop!.max ? `（已循环 ${rounds} 轮）` : ''}`,
            input: 'issues' as const,
            inputPrompt: `补充给${target.name}的意见（可留空）`,
          }] : []),
          ...(v.issues?.length ? [{ key: 't', label: '转为待办（本次不修复）', input: 'issues' as const, inputPrompt: '勾选要转为待办的问题，无需填写' }] : []),
        ],
      });
      if (ans.key === 'y') { await decide(ctx, stage, 'accept', undefined, ans.reason); return { type: 'passed', value: true }; }
      if (ans.key === 't') {
        // 每条问题记成一条待办，以后单独跑；记完回到这张卡，接着决定这次怎么办
        const picked: string[] = ans.issues ?? v.issues;
        for (const text of picked) await addTodo({ text, repo: ctx.ws.ref.repo, templateId: 'quick', source: { runId: ctx.run.id, stage: stage.id } });
        if (picked.length) {
          await decide(ctx, stage, 'to-todo', picked.join('\n'));
          ctx.desk.notice(ctx.run, 'ok', `已转为待办 ${picked.length} 条`);
        }
        continue;
      }
      if (ans.key === 'f') {
        const picked: string[] = ans.issues ?? v.issues;
        // 没有任何要修的内容就打回，执行积木会当成从头重来，白丢一版
        const feedback = picked.length || ans.text?.trim() ? fixBrief(v, picked, ans.text, stuck) : '';
        if (!feedback) { ctx.desk.notice(ctx.run, 'warn', '未选择要修复的问题，也未填写补充意见，未退回'); continue; }
        await decide(ctx, stage, 'send-back', feedback);
        return { type: 'passed', value: false, feedback, escalate: stuck.length > 0 };
      }
      return goBack(ctx, stage, ans);
    }
  },

  async auto(ctx, stage) {
    const v = JSON.parse(await read(outputFile(ctx.run, pending(ctx, stage), 'main')));
    if (v.verdict === 'pass') return { outcome: { type: 'passed', value: true } };
    const issues: string[] = v.issues ?? [];
    const stuck = await repeats(ctx, stage, pending(ctx, stage));
    const feedback = fixBrief(v, issues, undefined, stuck) || String(v.summary ?? '复核没有通过');
    // 不在循环里就没处打回，只能叫人
    return { outcome: { type: 'passed', value: false, feedback, escalate: stuck.length > 0 }, issue: `${stage.name}未通过：${v.summary ?? ''}`, must: !feedbackLoop(ctx, stage) };
  },
};
