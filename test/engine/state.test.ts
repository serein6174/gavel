import './env.ts';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { cp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { codePack } from '../../src/packs/code/index.ts';
import { BUILTIN_TEMPLATES } from '../../src/paths.ts';
import {
  attemptDir, beginAttempt, currentAttempt, depsOf, finalize, finishAttempt, isValid, lockRun, markInterrupted, newRun, nextStage,
  nodeOf, redo, reopen, saveRun, loadRun, templateDirOf, type RunV2,
} from '../../src/state.ts';
import { newRunId, runDir } from '../../src/store.ts';
import { loadTemplate } from '../../src/template/load.ts';
import type { Template } from '../../src/template/types.ts';
import { order } from '../../src/template/validate.ts';
import { RunManager } from '../../electron/run-manager.ts';

const t: Template = await loadTemplate(join(BUILTIN_TEMPLATES, 'default'), codePack);

async function fresh(): Promise<RunV2> {
  const id = newRunId();
  const run = newRun({
    id, params: { request: '需求' }, templateId: 'default', templateHash: t.hash,
    workspace: { kind: 'git', repo: '/r', baseSha: 'b', baseBranch: 'main', branch: 'gavel/x', path: '/w' },
    roles: { ideator: 'claude', planner_a: 'claude', planner_b: 'codex', judge: 'claude', author: 'claude', reviewer: 'codex' },
  }, t);
  await saveRun(run);
  return run;
}

let seq = 0;
// 给一块积木造一次尝试（内容每次不同）并定稿
async function produce(run: RunV2, stageId: string, by = 'role') {
  const a = await beginAttempt(run, t, stageId, by);
  const f = join(attemptDir(run.id, stageId, a.n), 'out.md');
  await writeFile(f, `内容 ${++seq}`);
  await finishAttempt(run, stageId, a.n, { out: f });
  finalize(run, stageId, a.n);
  return a;
}

const valid = (run: RunV2) => order(t).filter((s) => isValid(run, t, s.id)).map((s) => s.id);

test('逐步推进，直到全部有效', async () => {
  const run = await fresh();
  const seen: string[] = [];
  for (let s = nextStage(run, t); s; s = nextStage(run, t)) {
    seen.push(s.id);
    await produce(run, s.id);
  }
  assert.deepEqual(seen, ['brief', 'plan', 'review', 'exec', 'verify', 'merge']);
  assert.deepEqual(valid(run), seen);
});

test('上游换了定稿，下游全部失效，上游不受影响', async () => {
  const run = await fresh();
  for (let s = nextStage(run, t); s; s = nextStage(run, t)) await produce(run, s.id);
  await produce(run, 'plan', 'human');
  assert.deepEqual(valid(run), ['brief', 'plan']);
  assert.equal(nextStage(run, t)!.id, 'review');
});

test('回退：目标重跑，循环轮次归 1，待修复问题清掉，会话留着', async () => {
  const run = await fresh();
  for (let s = nextStage(run, t); s; s = nextStage(run, t)) await produce(run, s.id);
  run.loops.fix.iter = 3;
  nodeOf(run, 'exec').feedback = '修一下';
  nodeOf(run, 'exec').session = 's1';
  run.done = true;
  await reopen(run, t, 'plan');
  assert.equal(nextStage(run, t)!.id, 'plan');
  assert.equal(run.loops.fix.iter, 1);
  assert.equal(nodeOf(run, 'exec').feedback, undefined);
  assert.equal(nodeOf(run, 'exec').session, 's1');
  assert.equal(run.done, false);
  assert.deepEqual(valid(run), ['brief']);
});

test('循环多一轮：循环体失效，循环外的上游仍有效', async () => {
  const run = await fresh();
  for (let s = nextStage(run, t); s; s = nextStage(run, t)) await produce(run, s.id);
  run.loops.fix.iter += 1;
  assert.deepEqual(valid(run), ['brief', 'plan', 'review']);
});

test('换了复核的模型：只有复核失效', async () => {
  const run = await fresh();
  for (let s = nextStage(run, t); s; s = nextStage(run, t)) await produce(run, s.id);
  run.roles.reviewer = 'claude';
  assert.deepEqual(valid(run), ['brief', 'plan', 'review', 'exec', 'merge']);
});

test('桌面运行换模型：定稿和待确认的结果仍可用，重做使用新绑定', async () => {
  const run = await fresh();
  await cp(join(BUILTIN_TEMPLATES, 'default'), templateDirOf(run.id), { recursive: true });
  await produce(run, 'brief');
  const plan = await produce(run, 'plan', 'planner_a');
  nodeOf(run, 'brief').session = 'old-session';
  nodeOf(run, 'plan').final = undefined;
  await saveRun(run);

  const manager = new RunManager(() => {});
  await manager.load();
  await manager.changeModels(run.id, { ideator: 'gemini', planner_a: 'codex/gpt-test' });
  const saved = await loadRun(run.id);
  assert.equal(saved.roles.planner_a, 'codex/gpt-test');
  assert.equal(saved.nodes.brief.session, undefined);
  assert.ok(isValid(saved, t, 'brief'));
  const pending = currentAttempt(saved, t, 'plan');
  assert.equal(pending?.n, plan.n);
  assert.equal(pending?.roleModels?.planner_a, 'claude');
  redo(saved, t, 'plan');
  assert.equal(currentAttempt(saved, t, 'plan'), undefined);
  const retried = await beginAttempt(saved, t, 'plan', 'planner_a');
  assert.notEqual(retried.key, plan.key);
});

test('重做：指纹变化；跑完未拍板的尝试能被找回', async () => {
  const run = await fresh();
  await produce(run, 'brief');
  const a = await beginAttempt(run, t, 'plan', 'planner_a');
  const f = join(attemptDir(run.id, 'plan', a.n), 'out.md');
  writeFileSync(f, 'x');
  await finishAttempt(run, 'plan', a.n, { out: f });
  assert.equal(currentAttempt(run, t, 'plan')!.n, a.n, '跑完还没待确认：续跑时应该直接出卡，不重跑');
  redo(run, t, 'plan', { feedback: '更细' });
  assert.equal(currentAttempt(run, t, 'plan'), undefined, '重做后旧的尝试不能再用');
});

test('存盘再读回；运行中的尝试标成中断', async () => {
  const run = await fresh();
  await produce(run, 'brief');
  await beginAttempt(run, t, 'plan', 'planner_a');
  await saveRun(run);
  const back = await loadRun(run.id);
  assert.deepEqual(back, JSON.parse(JSON.stringify(run)));
  assert.deepEqual(markInterrupted(back), ['plan']);
  assert.equal(back.nodes.plan.attempts[0].status, 'interrupted');
  assert.equal(currentAttempt(back, t, 'plan'), undefined);
});

test('旧版状态文件：没有转换器时报错', async () => {
  const id = newRunId();
  const run = await fresh();
  writeFileSync(join(runDir(run.id), 'state.json'), JSON.stringify({ id, stage: 'plan' }));
  await assert.rejects(loadRun(run.id), /旧版格式/);
});

test('运行锁：同一次运行不能被两处同时驱动', async () => {
  const run = await fresh();
  const release = await lockRun(run.id);
  await assert.rejects(lockRun(run.id), /正在另一个窗口或终端里进行/);
  await release();
  const again = await lockRun(run.id);
  await again();
  // 锁文件里的进程已经不存在：可以接管
  writeFileSync(join(runDir(run.id), 'lock'), '999999');
  await (await lockRun(run.id))();
  // 锁被另一个活着的进程占着：拒绝
  writeFileSync(join(runDir(run.id), 'lock'), String(process.ppid));
  await assert.rejects(lockRun(run.id), new RegExp(`进程 ${process.ppid}`));
});

// 固定种子的随机数
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

test('随机回退与编辑后，有效集合与朴素参照一致（200 组）', async () => {
  const stages = order(t);
  for (let round = 0; round < 200; round++) {
    const rand = rng(round + 1);
    const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
    const run = await fresh();
    // 参照：每块积木一个版本号；定稿时记下各个上游当时的版本。有效 = 记下的版本都没变，且上游有效
    const version: Record<string, number> = {};
    const sawDeps: Record<string, Record<string, number>> = {};
    const refValid = (id: string): boolean => {
      const s = stages.find((x) => x.id === id)!;
      return id in sawDeps && depsOf(s).every((d) => refValid(d) && sawDeps[id][d] === version[d]);
    };
    const stamp = (id: string) => {
      const s = stages.find((x) => x.id === id)!;
      version[id] = (version[id] ?? 0) + 1;
      sawDeps[id] = Object.fromEntries(depsOf(s).map((d) => [d, version[d]]));
    };

    for (let step = 0; step < 14; step++) {
      const finals = stages.filter((s) => run.nodes[s.id].final !== undefined).map((s) => s.id);
      const op = rand();
      if (op < 0.55 || !finals.length) {
        const s = nextStage(run, t);
        if (!s) continue;
        await produce(run, s.id);
        stamp(s.id);
      } else if (op < 0.8) {
        const id = pick(finals);
        // 回退：目标和排在它后面的积木都要重跑
        await reopen(run, t, id);
        for (const s of stages.slice(stages.findIndex((x) => x.id === id))) delete sawDeps[s.id];
      } else {
        // 人工编辑：只有上游都有效的定稿才编辑得了
        const id = pick(finals);
        if (!refValid(id)) continue;
        await produce(run, id, 'human');
        stamp(id);
      }
      assert.deepEqual(valid(run), stages.map((s) => s.id).filter(refValid), `第 ${round} 组第 ${step} 步`);
    }
  }
});
