// 拆分并行：按任务清单让几个主笔同时做，每条任务在自己的工作区里做完、单独复核，通过后集成进这次运行的主工作区。
// 任务的进度存在执行积木的私有数据里，中途被打断后继续时，已经集成的任务不重做。
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as g from '../git.ts';
import { renderPrompt } from '../packs/types.ts';
import { attemptDir, finalAttempt, nodeOf, outputFile, type Attempt } from '../state.ts';
import type { Task, TaskList } from '../tasks.ts';
import type { StageSpec } from '../template/types.ts';
import { openWorkspace, type Workspace } from '../workspace.ts';
import { agent, inputVars, Pause, promptText, save, type Ctx } from './ctx.ts';

// waiting 等依赖或空位；working 在做或在复核；integrated 已合进主工作区；
// failed 复核几轮都没通过（或出错）；conflict 集成时冲突解决不了；blocked 依赖的任务没做成
export type SubtaskStatus = 'waiting' | 'working' | 'integrated' | 'failed' | 'conflict' | 'blocked';

export interface SubtaskState {
  status: SubtaskStatus;
  branch?: string;
  path?: string;
  // 这条任务从哪个版本开始做（复核看的改动就是相对它的）
  start?: string;
  session?: string;
  rounds: number;
  // 给人看的一句话：为什么没做成，或者复核的结论
  note?: string;
  // 每轮的执行日志和复核报告（相对运行目录）
  logs: string[];
  // 最近一次复核的结构化结论，打回时拿来当修复说明
  lastReview?: string;
}

export interface SplitData {
  // 清单和起点的指纹：变了就从头做
  key: string;
  // 集成到哪个版本了
  integrated: string;
  tasks: Record<string, SubtaskState>;
  // 只重做这几条（确认卡上「打回指定任务」）
  redo?: string[];
}

const MAX_ROUNDS = 3;
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const UNRESOLVED = /^\s*【无法解决】/;

export const STATUS_TEXT: Record<SubtaskStatus, string> = {
  waiting: '等待', working: '进行中', integrated: '已集成', failed: '未通过', conflict: '集成冲突', blocked: '被阻塞',
};

export const splitDataOf = (ctx: Ctx, stage: StageSpec) => nodeOf(ctx.run, stage.id).data.split as SplitData | undefined;

export async function taskListOf(ctx: Ctx, stage: StageSpec): Promise<TaskList> {
  const a = finalAttempt(ctx.run, stage.split!)!;
  return JSON.parse(await readFile(outputFile(ctx.run, a, 'json'), 'utf8'));
}

const taskText = (t: Task) => `${t.goal.trim()}\n\n- 预计改动的文件：${t.files.join('、') || '未列出'}\n- 验收标准：\n${t.acceptance.map((x, i) => `  - A${i + 1} ${x}`).join('\n')}`;

// 一把锁：集成要一个一个来，主工作区同一时刻只能有一次合并
function mutex() {
  let tail = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn);
    tail = run.then(() => undefined, () => undefined);
    return run;
  };
}

// 复核不通过时交给主笔的修复说明
function fixNote(v: any, extra?: string): string {
  const fails = (v?.items ?? []).filter((i: any) => i.status === 'fail').map((i: any) => `- ${i.id}　${i.title}\n  ${String(i.evidence ?? '').replace(/\n/g, '\n  ')}`);
  const issues = (v?.issues ?? []).map((x: string, i: number) => `${i + 1}. ${x}`);
  return [
    fails.length ? `## 复核判不通过的项\n\n${fails.join('\n')}` : '',
    issues.length ? `## 修改要求\n\n${issues.join('\n')}` : '',
    extra?.trim() ? `## 用户补充\n\n${extra.trim()}` : '',
  ].filter(Boolean).join('\n\n') || '复核没有通过，请按复核报告修复。';
}

// 按清单把任务做完（或者只重做 only 里的几条，带上 feedback）。返回这一次的执行日志
export async function runSubtasks(ctx: Ctx, stage: StageSpec, a: Attempt, opts: { only?: string[]; feedback?: string } = {}): Promise<string> {
  const { run, ws, desk } = ctx;
  const node = nodeOf(run, stage.id);
  const list = await taskListOf(ctx, stage);
  const byId = new Map(list.tasks.map((t) => [t.id, t]));
  const dir = attemptDir(run.id, stage.id, a.n);
  await ws.ensure();

  const key = sha(JSON.stringify(list) + ws.ref.baseSha);
  let data = node.data.split as SplitData | undefined;
  if (!opts.only && data?.key !== key) {
    // 清单变了或者第一次做：从起点开始，所有任务重来
    await ws.resetTo(ws.ref.baseSha);
    data = { key, integrated: ws.ref.baseSha, tasks: Object.fromEntries(list.tasks.map((t) => [t.id, { status: 'waiting' as const, rounds: 0, logs: [] }])) };
    node.data.split = data;
  } else {
    // 接着做：主工作区回到集成好的版本；上次做到一半的任务从头来
    await ws.resetTo(data!.integrated);
    for (const st of Object.values(data!.tasks)) if (st.status === 'working') Object.assign(st, { status: 'waiting', branch: undefined, path: undefined, session: undefined, rounds: 0 });
  }
  const d = data!;
  const redoing = new Set(opts.only ?? []);
  for (const id of redoing) if (d.tasks[id]) d.tasks[id].status = 'waiting';
  // 之前被阻塞的，这次看看依赖是不是好了
  for (const st of Object.values(d.tasks)) if (st.status === 'blocked') st.status = 'waiting';
  await save(ctx);

  const limit = stage.parallel ?? 3;
  const integrate = mutex();
  const lines: string[] = [];
  const report = (id: string, text: string) => { lines.push(`- ${id} ${byId.get(id)?.title ?? ''}：${text}`); desk.notice(run, 'info', `${id}：${text}`); };
  const others = (id: string) => list.tasks.filter((t) => t.id !== id).map((t) => `- ${t.id} ${t.title}（${t.files.join('、') || '未列出文件'}）`).join('\n') || '（没有其他任务）';
  const vars = await inputVars(ctx, stage);
  const inputs = `${vars.inputs}\n\n## 拆分说明\n${list.notes}`;
  const subCtx = (w: Workspace): Ctx => ({ ...ctx, ws: w });

  async function work(t: Task) {
    const st = d.tasks[t.id];
    st.status = 'working';
    const feedback = redoing.has(t.id) ? fixNote(st.lastReview ? JSON.parse(await readFile(join(dir, '..', '..', '..', st.lastReview), 'utf8').catch(() => 'null')) : undefined, opts.feedback) : undefined;
    // 第一次做（或上次没留下工作区）：从当前集成好的版本开一个工作区
    if (!st.path || !existsSync(st.path)) {
      const start = await integrate(async () => ws.head());
      Object.assign(st, { start, branch: `${ws.ref.branch}-${t.id}-a${a.n}`, path: `${ws.ref.path}-${t.id}-a${a.n}`, session: undefined, rounds: 0 });
      await g.addWorktree(ws.ref.repo, st.path!, st.branch!, start);
    }
    await save(ctx);
    const tws = openWorkspace({ ...ws.ref, path: st.path!, branch: st.branch!, baseSha: st.start! });
    const tctx = subCtx(tws);

    let next = feedback;
    let passed = false;
    for (let r = 1; r <= MAX_ROUNDS; r++) {
      st.rounds += 1;
      const prompt = next
        ? renderPrompt(promptText(ctx, 'builtin:task-fix'), { 'task.id': t.id, feedback: next })
        : renderPrompt(promptText(ctx, 'builtin:task-execute'), { inputs, task: taskText(t), 'task.id': t.id, 'task.title': t.title, others: others(t.id) });
      const out = await agent(tctx, stage, a, `${t.id}·主笔-${st.rounds}`, stage.role!, {
        access: 'write', system: stage.system ? promptText(ctx, stage.system) : undefined,
        prompt: next && !st.session ? `# 这条任务\n\n${taskText(t)}\n\n${prompt}` : prompt, resume: next ? st.session : undefined,
      });
      st.session = out.sessionId;
      await tws.commit(`gavel: ${t.id} 第 ${st.rounds} 轮`);
      const log = join(dir, `${t.id}-exec-${st.rounds}.md`);
      await writeFile(log, out.text);

      const head = await tws.head();
      const v = await agent(tctx, stage, a, `${t.id}·复核-${st.rounds}`, stage.task_review!, {
        access: 'write', inWorkspace: true, noFileWrites: true, system: promptText(ctx, 'builtin:verify-system'),
        prompt: renderPrompt(promptText(ctx, 'builtin:task-verify'), { inputs, task: taskText(t), 'task.id': t.id, 'task.title': t.title, base: st.start! }),
        schema: ctx.pack.types.findings.schema,
      });
      if (!(await tws.isClean()) || (await tws.head()) !== head) await tws.resetTo(head);
      const json = join(dir, `${t.id}-review-${st.rounds}.json`);
      const md = join(dir, `${t.id}-review-${st.rounds}.md`);
      await writeFile(json, JSON.stringify(v.structured, null, 2));
      await writeFile(md, ctx.pack.types.findings.render!(v.structured));
      const rel = (f: string) => f.slice(join(dir, '..', '..', '..').length + 1);
      st.logs.push(rel(log), rel(md));
      st.lastReview = rel(json);
      st.note = v.structured?.summary;
      await save(ctx);
      if (v.structured?.verdict === 'pass') { passed = true; break; }
      next = fixNote(v.structured);
      report(t.id, `第 ${st.rounds} 轮复核没有通过${r < MAX_ROUNDS ? '，退回修复' : ''}`);
    }
    if (!passed) {
      st.status = 'failed';
      report(t.id, `复核 ${MAX_ROUNDS} 轮仍未通过：${st.note ?? ''}`);
      return;
    }
    await integrate(() => merge(t, st));
  }

  // 把一条任务合进主工作区。有冲突先交给主笔解决，解决不了就放弃这次合并
  async function merge(t: Task, st: SubtaskState) {
    const message = `gavel: 集成 ${t.id} ${t.title}`;
    try {
      await g.git(ws.ref.path, '-c', 'user.name=gavel', '-c', 'user.email=gavel@localhost', 'merge', '--no-ff', '--no-verify', '-m', message, st.branch!);
    } catch {
      const files = (await g.git(ws.ref.path, 'diff', '--name-only', '--diff-filter=U').catch(() => '')).split('\n').filter(Boolean);
      if (!files.length) { await g.git(ws.ref.path, 'merge', '--abort').catch(() => {}); return fail('合并失败（不是文件冲突）'); }
      report(t.id, `集成时 ${files.join('、')} 有冲突，交给主笔解决`);
      const done = list.tasks.filter((x) => d.tasks[x.id].status === 'integrated').map((x) => `- ${x.id} ${x.title}`).join('\n') || '（无）';
      const out = await agent(ctx, stage, a, `${t.id}·集成`, stage.role!, {
        access: 'write', prompt: renderPrompt(promptText(ctx, 'builtin:integrate'), { 'task.id': t.id, 'task.title': t.title, task: taskText(t), files: files.map((f) => `- ${f}`).join('\n'), done }),
      });
      const markers = await Promise.all(files.map(async (f) => /^(<{7}|>{7}) /m.test(await readFile(join(ws.ref.path, f), 'utf8').catch(() => ''))));
      if (UNRESOLVED.test(out.text) || markers.some(Boolean)) {
        await g.git(ws.ref.path, 'merge', '--abort').catch(() => ws.resetTo(d.integrated));
        return fail(UNRESOLVED.test(out.text) ? out.text.replace(UNRESOLVED, '').trim().slice(0, 300) : '冲突没有解决干净');
      }
      await g.git(ws.ref.path, 'add', '-A');
      await g.git(ws.ref.path, '-c', 'user.name=gavel', '-c', 'user.email=gavel@localhost', 'commit', '-q', '--no-verify', '-m', message);
    }
    d.integrated = await ws.head();
    st.status = 'integrated';
    report(t.id, '复核通过，已集成');
    await save(ctx);

    async function fail(why: string) {
      st.status = 'conflict';
      st.note = why;
      report(t.id, `集成冲突，没有合进来：${why}`);
      await save(ctx);
    }
  }

  // 调度：依赖都集成了的任务才开始，同时最多 limit 条
  const running = new Map<string, Promise<void>>();
  for (;;) {
    for (const t of list.tasks) {
      const st = d.tasks[t.id];
      if (st.status !== 'waiting' || running.has(t.id)) continue;
      const deps = t.depends.map((x) => d.tasks[x]?.status);
      if (deps.some((s) => s === 'failed' || s === 'conflict' || s === 'blocked')) {
        st.status = 'blocked';
        st.note = `依赖的 ${t.depends.filter((x) => ['failed', 'conflict', 'blocked'].includes(d.tasks[x]?.status)).join('、')} 没有做成`;
        report(t.id, st.note);
        continue;
      }
      if (!deps.every((s) => s === 'integrated') || running.size >= limit) continue;
      running.set(t.id, work(t).catch(async (e) => {
        if (e instanceof Pause) throw e;
        st.status = 'failed';
        st.note = `出错：${String(e?.message ?? e).slice(0, 300)}`;
        report(t.id, st.note);
        await save(ctx);
      }).finally(() => running.delete(t.id)));
    }
    if (!running.size) break;
    await Promise.race(running.values());
  }
  d.redo = undefined;
  await ws.resetTo(d.integrated);
  await save(ctx);

  const table = list.tasks.map((t) => `| ${t.id} | ${t.title} | ${STATUS_TEXT[d.tasks[t.id].status]} | ${d.tasks[t.id].rounds} | ${(d.tasks[t.id].note ?? '').replace(/\n/g, ' ').slice(0, 200)} |`).join('\n');
  return `| 任务 | 内容 | 结果 | 轮数 | 说明 |\n|---|---|---|---|---|\n${table}\n\n## 过程\n\n${lines.join('\n') || '（无）'}`;
}
