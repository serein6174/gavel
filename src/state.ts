// 运行状态 v2：每块积木的尝试记录、定稿指针，以及「产出是否还有效」的计算。
// 有效性不靠手动标记：每次尝试记下它是由哪些输入算出来的（输入指纹），上游一变，下游的指纹就对不上了。
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { appendFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { HOME, runDir } from './store.ts';
import type { StageSpec, Template } from './template/types.ts';
import { allLoops, loopsOf, order } from './template/validate.ts';
import type { WorkspaceRef } from './workspace.ts';

export interface Attempt {
  n: number;
  // 这次尝试的输入指纹
  key: string;
  // 角色名；人工编辑记为 human
  by: string;
  status: 'running' | 'done' | 'interrupted';
  // 输出名 → 文件（相对运行目录）和内容哈希
  outputs: Record<string, { file: string; hash: string }>;
  sessionId?: string;
  roleModels?: Record<string, string>;
  reportedModels?: Record<string, string>;
  costUsd?: number;
  // 这次尝试自己的备注，如并行积木里哪份产出是哪个角色出的
  meta?: Record<string, unknown>;
  startedAt: string;
  endedAt?: string;
}

export interface NodeState {
  attempts: Attempt[];
  // 定稿的那次尝试的序号
  final?: number;
  // 同一块积木内续接用的会话
  session?: string;
  // 带给下一次尝试的意见或待修复问题
  feedback?: string;
  // 这一次修复换哪个角色的模型来做（同一项连续没过时）
  fixRole?: string;
  // 每次「重做」加一，让指纹变化
  gen: number;
  // 积木私有的数据，如比较积木的匿名映射、复核的结论
  data: Record<string, unknown>;
}

// reason：推翻、否掉、忽略意见时你选的原因；auto：这一步没有叫你，是按规则自动定的
export interface Decision { at: string; stage: string; action: string; note?: string; reason?: string; auto?: boolean }

export interface RunV2 {
  v: 2;
  id: string;
  params: Record<string, string>;
  workspace: WorkspaceRef;
  templateId: string;
  templateHash: string;
  // 角色 → 模型
  roles: Record<string, string>;
  nodes: Record<string, NodeState>;
  loops: Record<string, { iter: number }>;
  done: boolean;
  costUsd: number;
  // 其中走接口的模型花的（真金白银）；剩下的是订阅命令行按接口价折算的，不另外扣钱
  costApiUsd?: number;
  // 用过但没有价格的接口模型：它们的花费没算进上面的数
  unpricedModels?: string[];
  // 花费上限（美元）和每次追加的额度；没有就不限
  budgetUsd?: number;
  // 真实环境验收：主笔每轮写完，在隐藏的浏览器里打开成品页面检查一遍（新建时勾选）
  pageCheck?: boolean;
  decisionsByStage?: Record<string, string>;
  budgetStep?: number;
  // 没有沙箱时，接口模型要跑命令得你同意；点过「这次运行里都允许」就记在这里
  allowModelCommands?: boolean;
  decisions: Decision[];
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export const templateDirOf = (id: string) => join(runDir(id), 'template');
export const attemptDir = (id: string, stage: string, n: number) => join(runDir(id), 'stages', stage, `a${n}`);

export function nodeOf(run: RunV2, stageId: string): NodeState {
  return (run.nodes[stageId] ??= { attempts: [], gen: 0, data: {} });
}

export function iterOf(run: RunV2, loopId: string): number {
  return (run.loops[loopId] ??= { iter: 1 }).iter;
}

const stageOf = (t: Template, id: string): StageSpec => {
  const s = order(t).find((x) => x.id === id);
  if (!s) throw new Error(`模板里没有积木 ${id}`);
  return s;
};

// 这块积木依赖的上游积木（不含运行参数）
export function depsOf(s: StageSpec): string[] {
  const deps = s.inputs.filter((r) => !r.startsWith('params.'));
  if (s.candidates) deps.push(s.candidates);
  return [...new Set(deps)];
}

export function finalAttempt(run: RunV2, stageId: string): Attempt | undefined {
  const n = run.nodes[stageId];
  return n?.final === undefined ? undefined : n.attempts.find((a) => a.n === n.final);
}

// 一块积木定稿产出的整体哈希
function finalHash(run: RunV2, stageId: string): string | null {
  const a = finalAttempt(run, stageId);
  if (!a) return null;
  return sha(Object.keys(a.outputs).sort().map((k) => `${k}:${a.outputs[k].hash}`).join('\n'));
}

// 输入指纹；有输入还没定稿时返回 null
export function inputKey(run: RunV2, t: Template, stageId: string, bindings = run.roles): string | null {
  const s = stageOf(t, stageId);
  const inputs: string[] = [];
  for (const r of s.inputs) {
    if (r.startsWith('params.')) inputs.push(sha(run.params[r.slice(7)] ?? ''));
  }
  for (const d of depsOf(s)) {
    const h = finalHash(run, d);
    if (h === null) return null;
    inputs.push(`${d}=${h}`);
  }
  const { name: _name, ...spec } = s;
  const roles = [s.role, ...(s.roles ?? []), s.task_review].filter(Boolean).map((r) => `${r}=${bindings[r!]}`);
  const node = run.nodes[stageId];
  return sha(JSON.stringify({
    spec,
    roles,
    inputs,
    iters: loopsOf(t, stageId).map((l) => iterOf(run, l.loop)),
    feedback: node?.feedback ?? '',
    gen: node?.gen ?? 0,
  }));
}

export function isValid(run: RunV2, t: Template, stageId: string): boolean {
  const a = finalAttempt(run, stageId);
  if (!a) return false;
  if (!depsOf(stageOf(t, stageId)).every((d) => isValid(run, t, d))) return false;
  return a.key === inputKey(run, t, stageId, a.roleModels);
}

// 执行顺序里第一块无效的积木；全部有效返回 null
export function nextStage(run: RunV2, t: Template): StageSpec | null {
  return order(t).find((s) => !isValid(run, t, s.id)) ?? null;
}

// 已经跑完、指纹和现在一致、只差拍板的那次尝试（取最新的）
export function currentAttempt(run: RunV2, t: Template, stageId: string): Attempt | undefined {
  return run.nodes[stageId]?.attempts.findLast((a) => a.status === 'done' && a.key === inputKey(run, t, stageId, a.roleModels));
}

export async function beginAttempt(run: RunV2, t: Template, stageId: string, by: string): Promise<Attempt> {
  const key = inputKey(run, t, stageId);
  if (key === null) throw new Error(`积木 ${stageId} 的输入还没有定稿`);
  const node = nodeOf(run, stageId);
  const a: Attempt = { n: node.attempts.length + 1, key, by, status: 'running', outputs: {}, startedAt: new Date().toISOString() };
  node.attempts.push(a);
  await mkdir(attemptDir(run.id, stageId, a.n), { recursive: true });
  await appendEvent(run.id, { type: 'attempt-start', stage: stageId, n: a.n, by });
  return a;
}

// outputs：输出名 → 文件路径，或 { file, hash }（改动集这类不按文件内容算哈希的）
export async function finishAttempt(
  run: RunV2, stageId: string, n: number,
  outputs: Record<string, string | { file: string; hash: string }>,
  extra: { sessionId?: string; costUsd?: number } = {},
): Promise<void> {
  const a = nodeOf(run, stageId).attempts.find((x) => x.n === n);
  if (!a) throw new Error(`积木 ${stageId} 没有第 ${n} 次尝试`);
  for (const [name, o] of Object.entries(outputs)) {
    const file = typeof o === 'string' ? o : o.file;
    const hash = typeof o === 'string' ? sha(await readFile(file, 'utf8')) : o.hash;
    a.outputs[name] = { file: relative(runDir(run.id), file), hash };
  }
  a.status = 'done';
  a.endedAt = new Date().toISOString();
  Object.assign(a, extra);
  await appendEvent(run.id, { type: 'attempt-end', stage: stageId, n, costUsd: extra.costUsd ?? 0 });
}

export function outputFile(run: RunV2, a: Attempt, name: string): string {
  const o = a.outputs[name];
  if (!o) throw new Error(`这次尝试没有名为 ${name} 的输出`);
  return join(runDir(run.id), o.file);
}

export function finalize(run: RunV2, stageId: string, n: number): void {
  nodeOf(run, stageId).final = n;
}

// 同一块积木再跑一次。fresh：不带意见从头来，所在循环的轮次归 1
export function redo(run: RunV2, t: Template, stageId: string, opts: { feedback?: string; fresh?: boolean } = {}): void {
  const node = nodeOf(run, stageId);
  node.final = undefined;
  node.gen += 1;
  node.feedback = opts.feedback;
  node.fixRole = undefined;
  if (opts.fresh) for (const l of loopsOf(t, stageId)) run.loops[l.loop] = { iter: 1 };
}

// 回退到某块积木：它和排在它之后的积木全部重跑（即使重跑出来的内容碰巧和上次一样），
// 同时丢掉意见和待修复问题，相关循环的轮次归 1。
// 会话留着（对话积木回退后接着聊；执行积木没有待修复问题时本来就不续接）。
export async function reopen(run: RunV2, t: Template, stageId: string): Promise<void> {
  const all = order(t);
  const from = all.findIndex((s) => s.id === stageId);
  if (from < 0) throw new Error(`模板里没有积木 ${stageId}`);
  nodeOf(run, stageId).final = undefined;
  for (const s of all.slice(from)) {
    const node = nodeOf(run, s.id);
    node.gen += 1;
    node.feedback = undefined;
    node.fixRole = undefined;
    for (const l of loopsOf(t, s.id)) run.loops[l.loop] = { iter: 1 };
  }
  run.done = false;
  await appendEvent(run.id, { type: 'reopen', stage: stageId });
}

// 上次进程退出时还在跑的尝试，标成中断
export function markInterrupted(run: RunV2): string[] {
  const hit: string[] = [];
  for (const [id, node] of Object.entries(run.nodes)) {
    for (const a of node.attempts) if (a.status === 'running') { a.status = 'interrupted'; hit.push(id); }
  }
  return hit;
}

export function newRun(init: Pick<RunV2, 'id' | 'params' | 'workspace' | 'templateId' | 'templateHash' | 'roles'> & { budgetUsd?: number; pageCheck?: boolean; decisionsByStage?: Record<string, string> }, t: Template): RunV2 {
  const run: RunV2 = { v: 2, ...init, budgetStep: init.budgetUsd, nodes: {}, loops: {}, done: false, costUsd: 0, decisions: [] };
  for (const s of order(t)) nodeOf(run, s.id);
  for (const l of allLoops(t)) iterOf(run, l.loop);
  return run;
}

// ── 存取 ─────────────────────────────────────────────

const stateFile = (id: string) => join(runDir(id), 'state.json');

// 并行的模型调用会同时要求存盘，同一次运行的写入排队进行
const saving = new Map<string, Promise<void>>();

// 先写临时文件再改名，进程被杀也不会留下半个状态文件
export function saveRun(run: RunV2): Promise<void> {
  const write = async () => {
    await mkdir(runDir(run.id), { recursive: true });
    const tmp = `${stateFile(run.id)}.tmp`;
    await writeFile(tmp, JSON.stringify(run, null, 2));
    await rename(tmp, stateFile(run.id));
  };
  const next = (saving.get(run.id) ?? Promise.resolve()).then(write, write);
  saving.set(run.id, next);
  return next;
}

type LegacyConverter = (id: string, old: unknown) => Promise<RunV2>;
let convertLegacy: LegacyConverter | undefined;
export function setLegacyConverter(fn: LegacyConverter) {
  convertLegacy = fn;
}

export async function loadRun(id: string): Promise<RunV2> {
  const raw = JSON.parse(await readFile(stateFile(id), 'utf8'));
  if (raw?.v === 2) return raw;
  if (!convertLegacy) throw new Error(`运行 ${id} 是旧版格式`);
  const run = await convertLegacy(id, raw);
  await saveRun(run);
  return run;
}

export type RunEntry = RunV2 | { id: string; error: string };

export async function listRuns(): Promise<RunEntry[]> {
  const dir = join(HOME, 'runs');
  if (!existsSync(dir)) return [];
  const out: RunEntry[] = [];
  for (const id of (await readdir(dir)).sort()) {
    if (!existsSync(stateFile(id))) continue;
    try { out.push(await loadRun(id)); } catch (e: any) { out.push({ id, error: e?.message ?? String(e) }); }
  }
  return out;
}

// 只追加的事件记录，给以后的统计用；恢复状态不靠它
export async function appendEvent(id: string, ev: { type: 'attempt-start' | 'attempt-end' | 'decision' | 'reopen'; stage: string; [k: string]: unknown }): Promise<void> {
  await mkdir(runDir(id), { recursive: true });
  await appendFile(join(runDir(id), 'events.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...ev }) + '\n');
}

export async function recordDecision(run: RunV2, stage: string, action: string, note?: string, extra: { reason?: string; auto?: boolean } = {}): Promise<void> {
  run.decisions.push({ at: new Date().toISOString(), stage, action, note, ...extra });
  await appendEvent(run.id, { type: 'decision', stage, action, note, ...extra });
  await saveRun(run);
}

// ── 运行锁：同一次运行同一时刻只能有一个驱动 ─────────────

const held = new Set<string>();
// 正常退出、Ctrl-C 之后 process.exit 都会走到这里；被强杀时锁留着，靠进程号判断
process.on('exit', () => {
  for (const id of held) rmSync(join(runDir(id), 'lock'), { force: true });
});

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === 'EPERM'; }
}

export async function lockRun(id: string): Promise<() => Promise<void>> {
  const file = join(runDir(id), 'lock');
  const busy = (pid: number) => new Error(`这次运行正在另一个窗口或终端里进行（进程 ${pid}）`);
  if (held.has(id)) throw busy(process.pid);
  if (existsSync(file)) {
    const pid = Number(readFileSync(file, 'utf8'));
    // 锁文件里是本进程号但 held 里没有：上次没来得及释放，可以接管
    if (pid && pid !== process.pid && alive(pid)) throw busy(pid);
  }
  await mkdir(runDir(id), { recursive: true });
  await writeFile(file, String(process.pid));
  held.add(id);
  return async () => {
    held.delete(id);
    await rm(file, { force: true });
  };
}

// 花费分两笔说：接口调用是实际要付的；订阅命令行的是按接口价折算的，占的是订阅额度
export function costLine(run: { costUsd: number; costApiUsd?: number; unpricedModels?: string[] }): string {
  const api = run.costApiUsd ?? 0;
  return `接口调用实付 $${api.toFixed(2)}${unpricedNote(run)}；订阅折算 $${Math.max(0, run.costUsd - api).toFixed(2)}（占订阅额度，不另外扣费，仅 claude 有统计）`;
}

// 有模型没有价格时跟在接口花费后面的说明
export const unpricedNote = (run: { unpricedModels?: string[] }) => (run.unpricedModels?.length ? `（另有 ${run.unpricedModels.join('、')} 价格未知，未计入）` : '');

export function noteUnpriced(run: { unpricedModels?: string[] }, model: string) {
  if (!run.unpricedModels?.includes(model)) run.unpricedModels = [...(run.unpricedModels ?? []), model];
}
