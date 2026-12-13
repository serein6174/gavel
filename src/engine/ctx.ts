// 积木处理器共用的上下文和小工具：调模型、读输入、拼卡片、记人工改动。
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { callAgent, type Access, type AgentCall, type AgentKind, type AgentResult } from '../agents.ts';
import { browserAvailable } from '../browser-tools.ts';
import { modelInfo } from '../models.ts';
import { runSandboxed, sandboxAvailable } from '../sandbox.ts';
import { isWin } from '../platform.ts';
import type { Action, Answer, DecisionCard, Desk } from '../desk.ts';
import type { ArtifactType, Pack } from '../packs/types.ts';
import {
  attemptDir, beginAttempt, currentAttempt, finalAttempt, finishAttempt, noteUnpriced, outputFile, recordDecision, saveRun, templateDirOf,
  type Attempt, type RunV2,
} from '../state.ts';
import { runDir } from '../store.ts';
import type { LoopSpec, StageSpec, Template } from '../template/types.ts';
import { loopsOf, order } from '../template/validate.ts';
import type { Workspace } from '../workspace.ts';

export interface Ctx {
  run: RunV2;
  t: Template;
  pack: Pack;
  desk: Desk;
  ws: Workspace;
  // 这一步本来可以不叫人，驱动循环在这里写明为什么还是叫了；卡片会带上
  why?: string;
}

// 不出卡片时按规则直接得出的结果。issue：有什么状况（on-issue 档会因此叫人）；must：无论哪一档都得叫人
export interface AutoResult { outcome: Outcome; issue?: string; must?: boolean }

// 用户选择先停下（比如不同意执行某条命令）：这次运行暂停，之后可以继续
export class Pause extends Error {}

// 拍板的结果，由驱动循环统一处理
export type Outcome =
  | { type: 'final' }
  // 同一块积木再跑一次；fresh：不带意见从头来
  | { type: 'redo'; feedback?: string; fresh?: boolean }
  | { type: 'back'; to: string }
  // 仅复核：结论是否通过；不通过时带上交给执行积木的待修复问题
  // escalate：有同一项连续两轮没过，这一轮修复可以换人
  | { type: 'passed'; value: boolean; feedback?: string; escalate?: boolean }
  // 仅交付：stop 这次运行到此结束；pause 没做成，先停下，之后可以再来
  | { type: 'stop' }
  | { type: 'pause' };

export interface Produced {
  // 输出名 → 文件路径，或 { file, hash }
  outputs: Record<string, string | { file: string; hash: string }>;
  sessionId?: string;
}

export interface KindHandler {
  // 进入这块积木时显示的一句说明
  subtitle(ctx: Ctx, stage: StageSpec): string;
  produce(ctx: Ctx, stage: StageSpec, a: Attempt): Promise<Produced>;
  gate(ctx: Ctx, stage: StageSpec): Promise<Outcome>;
  // gate 不是 always 时用：不问人，按规则给出结果。没有这个方法的积木（交付）永远要拍板
  auto?(ctx: Ctx, stage: StageSpec): Promise<AutoResult>;
}

const COUNT = ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九'];
export const count = (n: number) => COUNT[n] ?? String(n);

export const stageDirOf = (ctx: Ctx, stage: StageSpec) => join(runDir(ctx.run.id), 'stages', stage.id);
export const typeOf = (ctx: Ctx, stage: StageSpec): ArtifactType => ctx.pack.types[stage.output!.type];
export const stageById = (ctx: Ctx, id: string): StageSpec => order(ctx.t).find((s) => s.id === id)!;
export const modelOf = (ctx: Ctx, role: string) => ctx.run.roles[role] as AgentKind;
export const read = (p: string) => readFile(p, 'utf8');

export const save = async (ctx: Ctx) => {
  await saveRun(ctx.run);
  ctx.desk.stateChanged?.(ctx.run);
};

// 下一块积木的名字，用在「通过，进入 xx」这类按钮上
export function nextName(ctx: Ctx, stage: StageSpec): string {
  const all = order(ctx.t);
  return all[all.findIndex((s) => s.id === stage.id) + 1]?.name ?? '完成';
}

// 调一次模型：进度显示、日志文件、累计花费都在这里处理
export async function agent(
  ctx: Ctx, stage: StageSpec, a: Attempt, label: string, role: string,
  // quiet：不往进度里推这次调用的内容和模型名（匿名的并行产出用，免得从进度里对出谁是谁）
  // noFileWrites：能跑命令但不许改文件（复核）
  call: { access: Access; system?: string; prompt: string; schema?: object; resume?: string; inWorkspace?: boolean; quiet?: boolean; noFileWrites?: boolean },
): Promise<AgentResult> {
  const model = modelOf(ctx, role);
  const ev = (kind: Parameters<Desk['progress']>[1]['kind'], text: string) => {
    if (!call.quiet) ctx.desk.progress(ctx.run, { stage: stage.id, label, kind, text, at: new Date().toISOString() });
  };
  ev('start', `${label}：${model}${call.resume ? '（续接会话）' : ''}`);
  // 第一次交代任务时说清楚环境里能做什么、不能做什么；续接的会话里已经说过了
  // 浏览器工具只给在工作区里干活的步骤（主笔、复核）；gemini 命令行要往工作区里写配置才能挂工具，暂时不给
  const browser = canBrowse(ctx, model) && (call.access === 'write' || call.inWorkspace) ? `${ctx.run.id}-${stage.id}-${a.n}` : undefined;
  if (!call.resume) call = { ...call, prompt: call.prompt + envNote(ctx, !!browser) };
  // 只读的积木看仓库本身；要写、要跑命令的，以及要看改动的（复核）在工作区里
  const { inWorkspace, quiet: _quiet, ...rest } = call;
  const cwd = call.access === 'write' || inWorkspace ? ctx.ws.workPath() : ctx.ws.sourcePath();
  const charge = async (usd: number, unpriced?: boolean) => {
    if (unpriced) noteUnpriced(ctx.run, model);
    ctx.run.costUsd += usd;
    if (modelInfo(model)?.api) ctx.run.costApiUsd = (ctx.run.costApiUsd ?? 0) + usd;
    a.costUsd = (a.costUsd ?? 0) + usd;
    await save(ctx);
  };
  // 走接口的模型自己不会跑命令，要动手的步骤由我们替它跑
  const runner = modelInfo(model)?.api && rest.access === 'write' ? await commandRunner(ctx, stage, cwd) : undefined;
  try {
    const r = await callAgent({ ...rest, ...runner, browser, agent: model, cwd, logFile: join(attemptDir(ctx.run.id, stage.id, a.n), `${label}.jsonl`), onEvent: ev });
    if (r.reportedModel) (a.reportedModels ??= {})[role] = r.reportedModel;
    await charge(r.costUsd ?? 0, r.unpriced);
    return r;
  } catch (e: any) {
    // 调用失败前花掉的钱也要算，不然预算看不到
    if (typeof e?.costUsd === 'number') await charge(e.costUsd, e.unpriced);
    throw e;
  }
}

// 告诉模型这次运行的环境。没有浏览器这件事不说清楚，方案里就会写出做不到的验收要求，复核又因为没法验证而一直判不通过
const canBrowse = (ctx: Ctx, model: string) => !!ctx.run.pageCheck && browserAvailable() && modelInfo(model)?.cli !== 'gemini';

function envNote(ctx: Ctx, browser = false): string {
  if (browser) {
    return `\n\n## 运行环境\n${[
      '这次运行开启了真实环境验收，你可以用 browser_ 开头的几个工具操作一个隐藏的浏览器：browser_open 打开工作区里的页面，browser_eval 读页面内容和量尺寸，browser_click、browser_type 操作页面，browser_console 看控制台报错。页面不能联网，只能打开工作区里的本地文件。',
      '需要在真实界面里确认的事，用这些工具去实际验证，把看到的结果作为证据；不要自己去找或者启动别的浏览器。',
      '你看不到截图的画面。纯视觉上的判断（好不好看、配色、对齐是否舒服）验不了，做复核时把这类项标成 manual（待人工验收），不要判成 fail。',
    ].map((l) => `- ${l}`).join('\n')}`;
  }
  const lines = ['这里没有可以由你操作的浏览器，也不能启动任何带界面的程序。'];
  if (ctx.run.pageCheck) lines.push('这次运行开启了真实环境验收：每轮改完，Gavel 会在隐藏的浏览器里打开入口页面（index.html），收集控制台报错、检查手机宽度下有没有横向溢出，结果会交给复核。它只做「打开页面」这一步，不会点击和输入。');
  lines.push(`需要在真实界面里才能确认的事（${ctx.run.pageCheck ? '点击、输入等交互流程，以及上面没有覆盖到的显示效果' : '页面实际显示效果、交互流程、浏览器控制台有没有报错'}）：做规划时不要把它列成必须由模型完成的步骤或验收项；做复核时把这类项标成 manual（待人工验收），不要因为自己没法验证就判成 fail。`);
  return `\n\n## 运行环境\n${lines.map((l) => `- ${l}`).join('\n')}`;
}

// 会拉起图形界面的命令：浏览器和驱动浏览器的工具、macOS 的 open / osascript、直接执行 .app 里的程序、Linux / Windows 的打开命令
// 只认工具和程序的名字，不认 webkit、safari 这类词：它们在样式表和代码里很常见，搜一下就会被误拦
export const GUI_COMMAND = /\b(playwright|puppeteer|selenium|chromedriver|geckodriver|chromium|google-chrome|msedge|osascript|xdg-open|simctl)\b|(^|[;&|]\s*)(open|start)\s|\.app\/Contents\/MacOS\//i;

// 替走接口的模型执行命令。有沙箱就在沙箱里直接跑（只能写工作目录、不能联网）；
// 沙箱不可用时由用户决定是否允许直接执行。
async function commandRunner(ctx: Ctx, stage: StageSpec, cwd: string): Promise<Pick<AgentCall, 'runCommand' | 'runCommandNote'>> {
  const sandboxed = await sandboxAvailable(cwd);
  const report = (r: { code: number; output: string }) => {
    const tail = r.output.trimEnd().slice(-12_000);
    return `退出码 ${r.code}${r.code === 124 ? '（超时）' : ''}\n${tail || '（没有输出）'}`;
  };
  const runCommand = async (command: string, timeoutSec?: number): Promise<string> => {
    const ms = Math.max(1, Math.min(1800, Math.floor(timeoutSec ?? 300))) * 1000;
    // 带界面的程序不替它起：会在用户屏幕上弹窗，沙箱里多半还起不来、直接崩溃
    if (GUI_COMMAND.test(command)) return '出错：不能启动浏览器、模拟器或其他带界面的程序（包括 Playwright、Puppeteer 这类会拉起浏览器的工具）。界面相关的检查请改用不需要浏览器的办法，比如直接检查文件内容、给逻辑写单元测试。';
    if (sandboxed) return report(await runSandboxed(cwd, command, ms));
    if (!ctx.run.allowModelCommands) {
      const ans = await ask(ctx, stage, {
        title: `「${stage.name}」的模型请求执行一条命令`,
        summary: `${command}\n\n执行位置：${cwd}\nGavel 未能在此目录启用命令沙箱。允许后，命令会以当前用户权限在系统中运行。`,
        artifacts: [],
        actions: [
          { key: 'y', label: '允许本次' },
          { key: 'a', label: '本次运行内全部允许' },
          { key: 'n', label: '不允许', danger: true },
        ],
      }, false);
      await decide(ctx, stage, ans.key === 'n' ? 'model-command-denied' : 'model-command-allowed', command);
      if (ans.key === 'n') return '用户没有同意执行这条命令。换一个办法，或者说明为什么需要它。';
      if (ans.key === 'a') { ctx.run.allowModelCommands = true; await save(ctx); }
    }
    return report(await ctx.ws.exec(command, ms));
  };
  return {
    runCommand,
    runCommandNote: (isWin ? `请使用 ${sandboxed ? 'PowerShell' : 'cmd.exe'} 命令语法。\n` : '') + (sandboxed
      ? '命令在沙箱里执行：只能写当前工作目录和临时目录，不能联网（所以装依赖、下载东西会失败）。'
      : '命令执行前需要用户同意，所以只跑必要的；被拒绝了就换个办法。'),
  };
}

// 解析提示词引用：内置的从领域包取，其余从运行目录里的模板副本读
export function promptText(ctx: Ctx, ref: string): string {
  if (ref.startsWith('builtin:')) return ctx.pack.prompts[ref.slice(8)];
  return readFileSync(join(templateDirOf(ctx.run.id), ref), 'utf8').replace(/\n$/, '');
}

// 一个输入给模型看时的标题和正文
async function inputOf(ctx: Ctx, ref: string): Promise<{ label: string; text: string }> {
  if (ref.startsWith('params.')) {
    const k = ref.slice(7);
    return { label: ctx.t.params[k]?.label ?? k, text: ctx.run.params[k] ?? '' };
  }
  const src = stageById(ctx, ref);
  const a = finalAttempt(ctx.run, ref)!;
  const type = typeOf(ctx, src);
  switch (src.kind) {
    case 'execute':
      return { label: `${src.name}的执行日志`, text: await read(outputFile(ctx.run, a, 'log')) };
    case 'verify':
      return { label: type.label, text: await read(outputFile(ctx.run, a, 'report')) };
    case 'run':
      return { label: `${src.name}的结果`, text: await read(outputFile(ctx.run, a, 'report')) };
    case 'judge':
      return { label: `定稿${type.label}`, text: await read(outputFile(ctx.run, a, 'main')) };
    case 'parallel': {
      const parts = await Promise.all(Object.keys(a.outputs).sort().map(async (k) => `## ${type.label} ${k}\n${await read(outputFile(ctx.run, a, k))}`));
      return { label: type.label, text: parts.join('\n\n') };
    }
    default:
      return { label: type.label, text: await read(outputFile(ctx.run, a, 'main')) };
  }
}

// 提示词里能用的输入变量：{{inputs}} 是全部输入（各带标题），{{input1}}、{{input1.label}}… 是单个
export async function inputVars(ctx: Ctx, stage: StageSpec): Promise<Record<string, string>> {
  const vars: Record<string, string> = {};
  const parts: string[] = [];
  for (const [i, ref] of stage.inputs.entries()) {
    const { label, text } = await inputOf(ctx, ref);
    vars[`input${i + 1}`] = text;
    vars[`input${i + 1}.label`] = label;
    parts.push(`## ${label}\n${text}`);
  }
  vars.inputs = parts.join('\n\n');
  return vars;
}

// 跑完、等拍板的那次尝试
export function pending(ctx: Ctx, stage: StageSpec): Attempt {
  const a = currentAttempt(ctx.run, ctx.t, stage.id);
  if (!a) throw new Error(`积木 ${stage.id} 没有待确认的产出`);
  return a;
}

// 把人的改动记成一次新的尝试：沿用上一次的输出，替换其中几项，去掉其中几项
// hashes：个别输出不按文件内容算哈希时（改动集用版本号）在这里给
export async function humanAttempt(ctx: Ctx, stage: StageSpec, base: Attempt, change: { set?: Record<string, string>; drop?: string[]; hashes?: Record<string, string> }): Promise<Attempt> {
  const a = await beginAttempt(ctx.run, ctx.t, stage.id, 'human');
  const dir = attemptDir(ctx.run.id, stage.id, a.n);
  const outputs: Record<string, string | { file: string; hash: string }> = {};
  for (const [name, o] of Object.entries(base.outputs)) {
    if (change.drop?.includes(name)) continue;
    const to = join(dir, basename(o.file));
    if (change.set && name in change.set) await writeFile(to, change.set[name]);
    else await copyFile(outputFile(ctx.run, base, name), to);
    // 没改过的输出沿用原来的哈希（改动集的哈希是提交号，不能按文件内容重算）
    outputs[name] = change.hashes?.[name] ? { file: to, hash: change.hashes[name] } : change.set && name in change.set ? to : { file: to, hash: o.hash };
  }
  a.meta = base.meta;
  if (base.roleModels) {
    a.roleModels = base.roleModels;
    a.key = base.key;
  }
  if (base.reportedModels) a.reportedModels = base.reportedModels;
  await finishAttempt(ctx.run, stage.id, a.n, outputs);
  await save(ctx);
  return a;
}

// 编辑用的草稿：界面改的是这份副本，确认后才记成一次新的尝试
export async function editCopy(ctx: Ctx, stage: StageSpec, file: string): Promise<string> {
  const dir = join(stageDirOf(ctx, stage), 'edit');
  await mkdir(dir, { recursive: true });
  const to = join(dir, basename(file));
  await copyFile(file, to);
  return to;
}

// 读回编辑后的草稿；空内容不算数
export async function takeEdit(ctx: Ctx, draft: string): Promise<string | null> {
  const text = await read(draft);
  if (text.trim()) return text;
  ctx.desk.notice(ctx.run, 'warn', '编辑后的内容为空，已保留原版本');
  return null;
}

const backAction = (): Action => ({ key: 'b', label: '回退到之前的步骤', input: 'back' });

// 拆分并行时几条任务可能同时要问人：卡片排队，一次只出一张
const asking = new Map<string, Promise<unknown>>();

// 出一张决策卡。withBack：带上「回退」动作（前面没有积木时自动省略）
export function ask(ctx: Ctx, stage: StageSpec, card: Omit<DecisionCard, 'stage' | 'backTo' | 'stageNames'>, withBack = true): Promise<Answer> {
  const next = (asking.get(ctx.run.id) ?? Promise.resolve()).then(() => askNow(ctx, stage, card, withBack), () => askNow(ctx, stage, card, withBack));
  asking.set(ctx.run.id, next.catch(() => undefined));
  return next;
}

async function askNow(ctx: Ctx, stage: StageSpec, card: Omit<DecisionCard, 'stage' | 'backTo' | 'stageNames'>, withBack: boolean): Promise<Answer> {
  const all = order(ctx.t);
  const before = all.slice(0, all.findIndex((s) => s.id === stage.id));
  const back = withBack && before.length > 0;
  return ctx.desk.decide(ctx.run, {
    ...card,
    ...(ctx.why ? { why: ctx.why } : {}),
    stage: stage.id,
    actions: back ? [...card.actions, backAction()] : card.actions,
    ...(back ? { backTo: before.map((s) => s.id), stageNames: Object.fromEntries(before.map((s) => [s.id, s.name])) } : {}),
  });
}

// 处理「回退」动作：记下决策，交给驱动循环
export async function goBack(ctx: Ctx, stage: StageSpec, a: Answer): Promise<Outcome> {
  await recordDecision(ctx.run, stage.id, 'back', a.stage);
  return { type: 'back', to: a.stage! };
}

export const decide = (ctx: Ctx, stage: StageSpec, action: string, note?: string, reason?: string) =>
  recordDecision(ctx.run, stage.id, action, note, reason ? { reason } : {});

// 这块积木的结论会交给哪个循环去打回（由内到外找第一个把它列在 feedback.from 里的）
export function feedbackLoop(ctx: Ctx, stage: StageSpec): LoopSpec | undefined {
  return loopsOf(ctx.t, stage.id).findLast((l) => l.feedback.from.includes(stage.id));
}

// 工作区对齐到输入里那份改动集的版本：上次被打断留下的文件或提交不能混进来。返回对齐后的版本号
export async function alignWorkspace(ctx: Ctx, stage: StageSpec): Promise<string> {
  await ctx.ws.ensure();
  const change = stage.inputs.map((r) => finalAttempt(ctx.run, r)).find((x) => x && /^[0-9a-f]{40}$/.test(x.outputs.main?.hash ?? ''));
  if (change && (!(await ctx.ws.isClean()) || (await ctx.ws.head()) !== change.outputs.main.hash)) await ctx.ws.resetTo(change.outputs.main.hash);
  return ctx.ws.head();
}

// 只读的积木跑完后，工作区必须和跑之前一样
export async function restoreWorkspace(ctx: Ctx, stage: StageSpec, head: string): Promise<void> {
  if ((await ctx.ws.isClean()) && (await ctx.ws.head()) === head) return;
  ctx.desk.notice(ctx.run, 'warn', `${stage.name}过程中工作区被改动，已还原`);
  await ctx.ws.resetTo(head);
}
