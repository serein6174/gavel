// 匿名比较：候选改名、乱序后交给评委打分，合并出一份定稿。
import { copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderPrompt } from '../../packs/types.ts';
import { attemptDir, finalAttempt, nodeOf, outputFile } from '../../state.ts';
import type { Artifact } from '../../desk.ts';
import type { StageSpec } from '../../template/types.ts';
import { agent, ask, count, decide, editCopy, goBack, humanAttempt, inputVars, nextName, pending, promptText, read, stageById, takeEdit, typeOf, type Ctx, type KindHandler, type Produced } from '../ctx.ts';
import { letters } from './parallel.ts';

// 匿名名字，以及它们在评分表里的字段名
const NAMES = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛'];
const KEYS = ['jia', 'yi', 'bing', 'ding', 'wu', 'ji', 'geng', 'xin'];
// 推翻或要求重评时可以顺手点的原因
const REASONS = ['遗漏关键点', '合并质量不佳', '更认可另一份的思路', '其他'];

// 还留着的候选（被否掉的不算）
function candidates(ctx: Ctx, stage: StageSpec) {
  const src = stageById(ctx, stage.candidates!);
  const a = finalAttempt(ctx.run, src.id)!;
  const left = Object.keys(a.outputs).sort();
  const rejected = letters(src.roles!.length).filter((k) => !left.includes(k));
  return { src, a, left, rejected };
}

export const judge: KindHandler = {
  subtitle: (ctx, stage) => {
    const src = stageById(ctx, stage.candidates!);
    return `1 个模型：评价${count(src.roles!.length)}份${typeOf(ctx, stage).label}，选取并汇总`;
  },

  async produce(ctx, stage, a): Promise<Produced> {
    const { run } = ctx;
    const node = nodeOf(run, stage.id);
    const type = typeOf(ctx, stage);
    const dir = attemptDir(run.id, stage.id, a.n);
    const c = candidates(ctx, stage);
    const final = join(dir, type.file.replace(/(\.\w+)$/, '-final$1'));
    const report = join(dir, 'review.md');

    if (c.left.length === 1) {
      // 只剩一份，不需要比较，直接作为定稿候选
      await copyFile(outputFile(run, c.a, c.left[0]), final);
      await writeFile(report, `# 评审跳过\n\n${type.label} ${c.rejected.join('、')} 已淘汰，直接采用${type.label} ${c.left[0]}。\n`);
      node.data.map = undefined;
      return { outputs: { main: final, report } };
    }

    // 匿名 + 随机顺序，防止位置偏好
    const shuffled = [...c.left];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = i - Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const names = NAMES.slice(0, shuffled.length);
    const keys = KEYS.slice(0, shuffled.length);
    const map = Object.fromEntries(names.map((n, i) => [n, shuffled[i]]));
    node.data.map = map;

    const texts = await Promise.all(shuffled.map((k) => read(outputFile(run, c.a, k))));
    const vars = {
      ...(await inputVars(ctx, stage)),
      candidates: names.map((n, i) => `## ${type.label}${n}\n${texts[i]}`).join('\n\n'),
      names: names.join(' / '),
      count: count(names.length),
      marks: names.map((n) => `【${n}】`).join(''),
      feedback: node.feedback,
    };
    const r = await agent(ctx, stage, a, 'judge', stage.roles![0], {
      access: stage.access === 'none' ? 'none' : 'read',
      system: stage.system ? renderPrompt(promptText(ctx, stage.system), vars) : undefined,
      prompt: renderPrompt(promptText(ctx, stage.prompt!), vars),
      schema: ctx.pack.judge.schema(keys, names),
    });
    const scores = join(dir, ctx.pack.types.scores.file);
    // label：候选叫什么（方案、大纲……），界面的评分表要用
    await writeFile(scores, JSON.stringify({ map, label: type.label, ...r.structured }, null, 2));
    await writeFile(report, ctx.pack.judge.render(r.structured, keys, names, map));
    await writeFile(final, ctx.pack.judge.final(r.structured));
    return { outputs: { main: final, report, scores } };
  },

  async gate(ctx, stage) {
    const type = typeOf(ctx, stage);
    const c = candidates(ctx, stage);
    for (;;) {
      const a = pending(ctx, stage);
      const compared = 'scores' in a.outputs;
      const final = outputFile(ctx.run, a, 'main');
      const reportMd = outputFile(ctx.run, a, 'report');
      const draft = await editCopy(ctx, stage, final);
      const report: Artifact = compared
        ? { kind: 'review', label: ctx.pack.types.scores.label, json: outputFile(ctx.run, a, 'scores'), md: reportMd }
        : { kind: 'markdown', label: ctx.pack.types.scores.label, path: reportMd };
      const ans = await ask(ctx, stage, {
        title: `待确认：定稿${type.label}`,
        artifacts: [report, { kind: 'markdown', label: `定稿${type.label}`, path: final }],
        actions: [
          { key: 'y', label: `通过定稿，交给${nextName(ctx, stage)}` },
          { key: 'e', label: `编辑定稿${type.label}`, input: 'edit', editPath: draft },
          ...(compared ? [
            ...c.left.map((k) => ({ key: `u${k.toLowerCase()}`, label: `不采纳${stage.name}结果，直接采用${type.label} ${k} 原文`, reasons: REASONS })),
            { key: 'r', label: `附意见，重新${stage.name}`, input: 'text' as const, inputPrompt: `给${stage.name}的意见`, reasons: REASONS },
          ] : []),
        ],
      });
      if (ans.key === 'y') { await decide(ctx, stage, 'approve'); return { type: 'final' }; }
      if (ans.key === 'e') {
        const text = await takeEdit(ctx, draft);
        if (text !== null) { await humanAttempt(ctx, stage, a, { set: { main: text } }); await decide(ctx, stage, 'edit'); }
        continue;
      }
      if (/^u[a-z]$/.test(ans.key)) {
        const k = ans.key.slice(1).toUpperCase();
        await humanAttempt(ctx, stage, a, { set: { main: await read(outputFile(ctx.run, c.a, k)) } });
        await decide(ctx, stage, `override-${k}`, undefined, ans.reason);
        ctx.desk.notice(ctx.run, 'warn', `定稿已替换为${type.label} ${k} 原文`);
        continue;
      }
      if (ans.key === 'r') { await decide(ctx, stage, 'redo', ans.text, ans.reason); return { type: 'redo', feedback: ans.text }; }
      return goBack(ctx, stage, ans);
    }
  },

  async auto(ctx, stage) {
    const a = pending(ctx, stage);
    if (!('scores' in a.outputs)) return { outcome: { type: 'final' } };
    // 几份总分一样，说明评委也拿不准，值得你看一眼
    const data = JSON.parse(await read(outputFile(ctx.run, a, 'scores')));
    const totals = KEYS.filter((k) => data.scores?.some((s: any) => k in s)).map((k) => data.scores.reduce((sum: number, s: any) => sum + Number(s[k] ?? 0), 0));
    const top = Math.max(...totals);
    const tie = totals.filter((x) => x === top).length > 1;
    return { outcome: { type: 'final' }, issue: tie ? `${stage.name}给出的最高总分有并列（${totals.join(' / ')}）` : undefined };
  },
};
