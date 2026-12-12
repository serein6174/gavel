// 跑命令：在工作区里执行模板写好的一条命令（测试、检查、构建），按退出码判断通过与否。不经过模型，不花钱。
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadSettings, saveSettings } from '../../settings.ts';
import { attemptDir, iterOf, outputFile } from '../../state.ts';
import type { StageSpec } from '../../template/types.ts';
import { alignWorkspace, ask, decide, feedbackLoop, goBack, nextName, pending, read, restoreWorkspace, stageById, Pause, type Ctx, type KindHandler } from '../ctx.ts';

// 把命令里的 ${params.xx} 换成这次运行的参数值
export const commandOf = (ctx: Ctx, stage: StageSpec) => stage.command!.replace(/\$\{params\.([\w-]+)\}/g, (_m, k: string) => ctx.run.params[k] ?? '');

const fingerprint = (repo: string, command: string) => createHash('sha256').update(`${repo}\n${command}`).digest('hex');

// 模板里的命令会直接在你的机器上执行，所以每个仓库里每条命令第一次跑之前都要你点头
async function approve(ctx: Ctx, stage: StageSpec, command: string): Promise<void> {
  const fp = fingerprint(ctx.ws.ref.repo, command);
  if ((await loadSettings()).allowedCommands?.includes(fp)) return;
  const ans = await ask(ctx, stage, {
    title: `允许「${stage.name}」执行这条命令吗？`,
    summary: `${command}\n\n在工作区里执行：${ctx.ws.workPath()}\n命令来自这次运行用的流程模板。`,
    artifacts: [],
    actions: [
      { key: 'y', label: '允许，这个仓库以后不再问' },
      { key: 'o', label: '只允许这一次' },
      { key: 'n', label: '不执行，先停下', danger: true },
    ],
  }, false);
  await decide(ctx, stage, ans.key === 'n' ? 'command-denied' : 'command-allowed', command);
  if (ans.key === 'n') throw new Pause(`没有执行「${stage.name}」的命令，运行已暂停`);
  if (ans.key === 'y') {
    // 卡片可能挂了很久，期间设置也许改过：重新读一遍再追加，免得把别的改动盖掉
    const now = await loadSettings();
    await saveSettings({ ...now, allowedCommands: [...new Set([...(now.allowedCommands ?? []), fp])] });
  }
}

// 失败时交给执行积木的话：命令、退出码、输出的末尾
function failure(check: { command: string; exitCode: number; tail: string }): string {
  return `命令 \`${check.command}\` 没有通过（退出码 ${check.exitCode}）。请修到它通过。输出末尾：\n\n${check.tail}`;
}

// 这些退出码说明命令本身没跑起来（超时、没权限、找不到），不是改动的问题，交给模型去修只会白花钱
const BROKEN: Record<number, string> = { 124: '超时', 126: '没有执行权限', 127: '找不到命令', 9009: '找不到命令' };

export const run: KindHandler = {
  subtitle: (ctx, stage) => `执行命令：${commandOf(ctx, stage)}`,

  async produce(ctx, stage, a) {
    const command = commandOf(ctx, stage);
    if (!command.trim()) throw new Error(`「${stage.name}」要执行的命令是空的。空命令会被当成通过，所以不执行；请检查新建运行时填的参数`);
    await approve(ctx, stage, command);
    const head = await alignWorkspace(ctx, stage);
    ctx.desk.progress(ctx.run, { stage: stage.id, label: stage.id, kind: 'cmd', text: command, at: new Date().toISOString() });
    const started = Date.now();
    const r = await ctx.ws.exec(command, (stage.timeout_sec ?? 600) * 1000);
    // 测试可能会留下临时文件，跑完还原
    await restoreWorkspace(ctx, stage, head);
    const tail = r.output.trimEnd().split('\n').slice(-120).join('\n');
    const check = { command, exitCode: r.code, passed: r.code === 0, seconds: Math.round((Date.now() - started) / 1000), tail };
    const dir = attemptDir(ctx.run.id, stage.id, a.n);
    const json = join(dir, ctx.pack.types.check.file);
    const report = join(dir, 'check.md');
    await writeFile(json, JSON.stringify(check, null, 2));
    await writeFile(report, `# ${stage.name}：${check.passed ? '通过' : '没有通过'}\n\n\`${command}\`　退出码 ${check.exitCode}　用时 ${check.seconds} 秒\n\n\`\`\`\n${tail}\n\`\`\`\n`);
    return { outputs: { main: json, report } };
  },

  async gate(ctx, stage) {
    const a = pending(ctx, stage);
    const check = JSON.parse(await read(outputFile(ctx.run, a, 'main')));
    const loop = feedbackLoop(ctx, stage);
    const target = loop && stageById(ctx, loop.feedback.to);
    const rounds = loop ? iterOf(ctx.run, loop.loop) : 0;
    const ans = await ask(ctx, stage, {
      title: `拍板：${stage.name}${check.passed ? '通过' : '没有通过'}`,
      artifacts: [{ kind: 'markdown', label: ctx.pack.types.check.label, path: outputFile(ctx.run, a, 'report') }],
      actions: [
        check.passed
          ? { key: 'y', label: `继续，进入${nextName(ctx, stage)}` }
          : { key: 'y', label: '仍然继续（忽略失败）', reasons: ['失败和这次改动无关', '环境问题', '之后再修', '其他'] },
        ...(target && !check.passed ? [{ key: 'f', label: `打回${target.name}修复${rounds >= loop!.max ? `（已循环 ${rounds} 轮）` : ''}` }] : []),
        { key: 'r', label: '重新跑一遍' },
      ],
    });
    if (ans.key === 'y') { await decide(ctx, stage, 'accept', undefined, ans.reason); return { type: 'passed', value: true }; }
    if (ans.key === 'f') { await decide(ctx, stage, 'send-back'); return { type: 'passed', value: false, feedback: failure(check) }; }
    if (ans.key === 'r') { await decide(ctx, stage, 'rerun'); return { type: 'redo' }; }
    return goBack(ctx, stage, ans);
  },

  async auto(ctx, stage) {
    const check = JSON.parse(await read(outputFile(ctx.run, pending(ctx, stage), 'main')));
    if (check.passed) return { outcome: { type: 'passed', value: true } };
    const broken = BROKEN[check.exitCode];
    if (broken) {
      return {
        outcome: { type: 'passed', value: false, feedback: failure(check) }, must: true,
        issue: `${stage.name}的命令没能正常跑起来（${broken}，退出码 ${check.exitCode}）。这多半是环境问题：工作区是新建的，可能还没装依赖`,
      };
    }
    // 不在循环里就没处打回，只能叫人
    return { outcome: { type: 'passed', value: false, feedback: failure(check) }, issue: `${stage.name}没有通过（退出码 ${check.exitCode}）`, must: !feedbackLoop(ctx, stage) };
  },
};
