// 并行产出：几个模型拿同一份输入，互相隔离，各出一份同格式的产出。
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderPrompt } from '../../packs/types.ts';
import { attemptDir, nodeOf, outputFile } from '../../state.ts';
import { agent, ask, count, decide, goBack, humanAttempt, inputVars, modelOf, nextName, pending, promptText, typeOf, type KindHandler } from '../ctx.ts';

// 候选的名字：A、B、C…
export const letters = (n: number) => Array.from({ length: n }, (_, i) => String.fromCharCode(65 + i));

export const parallel: KindHandler = {
  subtitle: (ctx, stage) => `${stage.roles!.length} 个模型：各自独立出${typeOf(ctx, stage).label}`,

  async produce(ctx, stage, a) {
    const vars = await inputVars(ctx, stage);
    const prompt = renderPrompt(promptText(ctx, stage.prompt!), { ...vars, feedback: nodeOf(ctx.run, stage.id).feedback });
    const system = stage.system ? renderPrompt(promptText(ctx, stage.system), vars) : undefined;
    const access = stage.access === 'none' ? 'none' : 'read';
    const names = letters(stage.roles!.length);
    // 并行、互不可见：各自一个新会话，拿到的提示词完全相同
    const results = await Promise.all(stage.roles!.map((role, i) => agent(ctx, stage, a, names[i], role, { access, system, prompt })));
    const outputs: Record<string, string> = {};
    for (const [i, r] of results.entries()) {
      outputs[names[i]] = join(attemptDir(ctx.run.id, stage.id, a.n), `${names[i]}.md`);
      await writeFile(outputs[names[i]], r.text);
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
        title: `拍板：${total}份${type.label}`,
        layout: left.length >= 2 ? 'compare' : undefined,
        artifacts: left.map((k) => ({ kind: 'markdown' as const, label: `${type.label} ${k}（${modelOf(ctx, stage.roles![all.indexOf(k)])}）`, path: outputFile(ctx.run, a, k) })),
        actions: [
          { key: 'y', label: `${left.length > 1 ? '都' : ''}送去${nextName(ctx, stage)}` },
          ...(left.length > 1 ? left.map((k) => ({
            key: `n${k.toLowerCase()}`,
            label: left.length === 2 ? `否掉 ${k}，只留 ${left.find((x) => x !== k)}` : `否掉 ${k}`,
          })) : []),
          { key: 'r', label: `附意见，${total}份都重出`, input: 'text', inputPrompt: `给${stage.name}的意见` },
        ],
      });
      if (ans.key === 'y') { await decide(ctx, stage, 'approve'); return { type: 'final' }; }
      if (ans.key === 'r') { await decide(ctx, stage, 'redo', ans.text); return { type: 'redo', feedback: ans.text }; }
      if (ans.key === 'b') return goBack(ctx, stage, ans);
      // 否掉一份：记成一次去掉它的人工尝试；只剩一份时直接往下走
      const out = ans.key.slice(1).toUpperCase();
      await humanAttempt(ctx, stage, a, { drop: [out] });
      await decide(ctx, stage, `reject-${out}`);
      if (left.length === 2) return { type: 'final' };
    }
  },
};
