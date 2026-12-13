// 并行产出：几个模型拿同一份输入，互相隔离，各出一份同格式的产出。
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderPrompt } from '../../packs/types.ts';
import { attemptDir, nodeOf, outputFile, type Attempt } from '../../state.ts';
import type { StageSpec } from '../../template/types.ts';
import { agent, ask, count, decide, goBack, humanAttempt, inputVars, modelOf, nextName, pending, promptText, read, typeOf, type Ctx, type KindHandler } from '../ctx.ts';

// 候选的名字：A、B、C…
export const letters = (n: number) => Array.from({ length: n }, (_, i) => String.fromCharCode(65 + i));

// 哪份候选是哪个角色出的。老的尝试没有记，那时是按角色顺序排的
export function authorOf(stage: StageSpec, a: Attempt, letter: string): string {
  const order = a.meta?.order as Record<string, string> | undefined;
  return order?.[letter] ?? stage.roles![letter.charCodeAt(0) - 65];
}

// 拍板时要不要瞒着你哪份是谁出的（默认瞒）
export const blind = (stage: StageSpec) => stage.blind !== false;

const reveal = (ctx: Ctx, stage: StageSpec, a: Attempt, label: string) =>
  Object.keys(a.outputs).sort().map((k) => `${label} ${k} 是 ${modelOf(ctx, authorOf(stage, a, k))}`).join('，');

export const parallel: KindHandler = {
  subtitle: (ctx, stage) => `${stage.roles!.length} 个模型：各自独立撰写${typeOf(ctx, stage).label}`,

  async produce(ctx, stage, a) {
    const vars = await inputVars(ctx, stage);
    const prompt = renderPrompt(promptText(ctx, stage.prompt!), { ...vars, feedback: nodeOf(ctx.run, stage.id).feedback });
    const system = stage.system ? renderPrompt(promptText(ctx, stage.system), vars) : undefined;
    const access = stage.access === 'none' ? 'none' : 'read';
    const names = letters(stage.roles!.length);
    // 匿名时把角色打乱再分配字母，你就没法从「A 总是第一个角色」猜出是谁
    const roles = [...stage.roles!];
    if (blind(stage)) {
      for (let i = roles.length - 1; i > 0; i--) {
        const j = i - Math.floor(Math.random() * (i + 1));
        [roles[i], roles[j]] = [roles[j], roles[i]];
      }
    }
    a.meta = { order: Object.fromEntries(names.map((n, i) => [n, roles[i]])) };
    // 并行、互不可见：各自一个新会话，拿到的提示词完全相同。进度里按角色顺序编号，不带字母，免得泄底
    const quiet = blind(stage);
    if (quiet) ctx.desk.progress(ctx.run, { stage: stage.id, label: stage.id, kind: 'start', text: `${roles.length} 个模型正在各自撰写${typeOf(ctx, stage).label}（匿名，不显示过程）`, at: new Date().toISOString() });
    const results = await Promise.all(roles.map((role, i) => agent(ctx, stage, a, `${stage.name}${stage.roles!.indexOf(role) + 1}`, role, { access, system, prompt, quiet }).then((r) => ({ r, name: names[i] }))));
    const outputs: Record<string, string> = {};
    for (const { r, name } of results) {
      outputs[name] = join(attemptDir(ctx.run.id, stage.id, a.n), `${name}.md`);
      await writeFile(outputs[name], r.text);
    }
    return { outputs };
  },

  async gate(ctx, stage) {
    const type = typeOf(ctx, stage);
    const all = letters(stage.roles!.length);
    const total = count(all.length);
    for (;;) {
      const a = pending(ctx, stage);
      const left = Object.keys(a.outputs).sort();
      const ans = await ask(ctx, stage, {
        title: `待确认：${total}份${type.label}`,
        layout: left.length >= 2 ? 'compare' : undefined,
        artifacts: left.map((k) => ({
          kind: 'markdown' as const,
          label: blind(stage) ? `${type.label} ${k}` : `${type.label} ${k}（${modelOf(ctx, authorOf(stage, a, k))}）`,
          path: outputFile(ctx.run, a, k),
        })),
        actions: [
          { key: 'y', label: `${left.length > 1 ? '全部' : ''}交给${nextName(ctx, stage)}` },
          ...(left.length > 1 ? left.map((k) => ({
            key: `n${k.toLowerCase()}`,
            label: left.length === 2 ? `淘汰 ${k}，保留 ${left.find((x) => x !== k)}` : `淘汰 ${k}`,
            reasons: ['方向不对', '太复杂', '不符合代码现状', '其他'],
          })) : []),
          { key: 'r', label: `附意见，${total}份全部重新生成`, input: 'text', inputPrompt: `给${stage.name}的意见` },
        ],
      });
      // 定下来之后揭晓各是谁出的。决策记录里带上作者，以后统计哪个模型的产出被采纳得多
      const done = (kept: Attempt) => { if (blind(stage)) ctx.desk.notice(ctx.run, 'info', `揭晓：${reveal(ctx, stage, kept, type.label)}`); };
      const who = (k: string) => `${authorOf(stage, a, k)}=${modelOf(ctx, authorOf(stage, a, k))}`;
      if (ans.key === 'y') { await decide(ctx, stage, 'approve', left.map(who).join(' ')); done(a); return { type: 'final' }; }
      if (ans.key === 'r') { await decide(ctx, stage, 'redo', ans.text); return { type: 'redo', feedback: ans.text }; }
      if (ans.key === 'b') return goBack(ctx, stage, ans);
      // 否掉一份：记成一次去掉它的人工尝试；只剩一份时直接往下走
      const out = ans.key.slice(1).toUpperCase();
      const kept = await humanAttempt(ctx, stage, a, { drop: [out] });
      await decide(ctx, stage, `reject-${out}`, who(out), ans.reason);
      if (left.length === 2) { done(kept); return { type: 'final' }; }
    }
  },

  async auto(ctx, stage) {
    const a = pending(ctx, stage);
    const empty = [];
    for (const k of Object.keys(a.outputs)) if (!(await read(outputFile(ctx.run, a, k))).trim()) empty.push(k);
    return { outcome: { type: 'final' }, issue: empty.length ? `${typeOf(ctx, stage).label} ${empty.join('、')} 是空的` : undefined };
  },
};
