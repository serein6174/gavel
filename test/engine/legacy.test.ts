// 旧版运行（写死五阶段时期的目录和状态文件）读到时自动转换，之后照常续跑。
import './env.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { drive } from '../../src/engine/driver.ts';
import { codePack } from '../../src/packs/code/index.ts';
import { convertLegacy } from '../../src/legacy.ts';
import { isValid, loadRun, setLegacyConverter, templateDirOf } from '../../src/state.ts';
import { HOME, newRunId, runDir } from '../../src/store.ts';
import { loadTemplate } from '../../src/template/load.ts';
import { order } from '../../src/template/validate.ts';
import { makeRepo, readCalls, useFakeWith } from './helpers.ts';
import { ScriptedDesk, type ScriptedAnswer } from './scripted-desk.ts';

Math.random = () => 0.1;
setLegacyConverter(convertLegacy);

const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'legacy');
const Y = (title: string): ScriptedAnswer => ({ title, answer: { key: 'y' } });
const golden = JSON.parse(readFileSync(join(import.meta.dirname, 'golden', 'default-happy.json'), 'utf8'));

// 把夹具放进数据目录，并配上一个真实的仓库和工作区
function plant(name: string): { id: string; repo: string } {
  const id = newRunId();
  const repo = makeRepo();
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).toString().trim();
  const worktree = join(HOME, 'worktrees', `legacy-${id}`);
  cpSync(join(FIXTURES, name), runDir(id), { recursive: true });
  const state = readFileSync(join(runDir(id), 'state.json'), 'utf8')
    .replaceAll('<RUN>', id).replaceAll('<REPO>', repo).replaceAll('<WORKTREE>', worktree).replaceAll('<BASE>', base);
  writeFileSync(join(runDir(id), 'state.json'), state);
  const patch = join(runDir(id), '4-exec', 'diff.patch');
  if (existsSync(patch)) {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: worktree, stdio: 'pipe' });
    execFileSync('git', ['worktree', 'add', '-q', '-b', `gavel/${id}`, worktree, base], { cwd: repo, stdio: 'pipe' });
    // 夹具里的补丁只用来展示；工作区里放一份等价的改动即可
    writeFileSync(join(worktree, 'greet.js'), 'export const greet = (n) => `你好，${n}`;\n');
    git('add', '-A');
    git('-c', 'user.name=gavel', '-c', 'user.email=gavel@localhost', 'commit', '-q', '-m', '旧版主笔');
  }
  return { id, repo };
}

test('旧版运行停在简报卡：转换后续跑到完成', async () => {
  const { id } = plant('at-brief');
  const script = useFakeWith((rs) => rs.filter((r) => !(r.when === '你是复核工程师' && r.times === 1)));
  const run = await loadRun(id);
  assert.equal(run.v, 2);
  assert.equal(run.nodes.brief.session, 'fake-1');
  const desk = new ScriptedDesk({ answers: [Y('方向简报'), Y('两份方案'), Y('定稿方案'), Y('主笔产出'), Y('复核结论'), { title: '合并到仓库', answer: { key: 'n' } }] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  // 简报卡直接出现，不重新对话；之后的卡片和默认流程一样
  assert.deepEqual(desk.cards.map((c) => c.title), golden.cards.map((c: any) => c.title));
  assert.deepEqual(desk.cards.map((c) => c.actions).slice(0, 4), golden.cards.map((c: any) => c.actions).slice(0, 4));
  assert.equal(readCalls(script).length, 5, '只应该调用规划两次、评审、主笔、复核');
});

test('旧版运行停在复核卡（已打回过一轮）：转换后再打回，主笔续接原来的会话', async () => {
  const { id } = plant('at-verify');
  const old = JSON.parse(readFileSync(join(runDir(id), 'state.json'), 'utf8'));
  const script = useFakeWith((rs) => rs);
  const run = await loadRun(id);
  assert.equal(run.loops.fix.iter, 2);
  assert.equal(run.costUsd, old.costUsd);
  assert.deepEqual(run.decisions, old.decisions);
  const desk = new ScriptedDesk({ answers: [
    { title: '复核结论', answer: { key: 'f', issues: ['README 里加用法说明'], text: '' } },
    Y('主笔产出'), Y('复核结论'), { title: '合并到仓库', answer: { key: 'n' } },
  ] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  assert.equal(desk.cards[0].actions[1], '退回主笔修复');
  const calls = readCalls(script);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].resume, old.execSession);
  assert.match(calls[0].prompt, /^复核发现了以下问题[\s\S]*1\. README 里加用法说明\n/);
  // 执行日志接着旧的往下写
  assert.match(calls[1].prompt, /# 第 1 轮[\s\S]*# 第 2 轮（修复复核问题）[\s\S]*# 第 3 轮（修复复核问题）/);
  assert.equal(run.loops.fix.iter, 3);
});

test('旧版已完成的运行：转换后是完成状态，历史产出都在', async () => {
  const { id } = plant('done');
  const run = await loadRun(id);
  assert.equal(run.done, true);
  const t = await loadTemplate(templateDirOf(id), codePack);
  assert.deepEqual(order(t).filter((s) => isValid(run, t, s.id)).map((s) => s.id), ['brief', 'plan', 'review', 'exec', 'verify', 'merge']);
  assert.deepEqual(run.roles, { ideator: 'claude', planner_a: 'claude', planner_b: 'codex', judge: 'claude', author: 'claude', reviewer: 'codex', fixer: '' });
  assert.ok(existsSync(join(runDir(id), 'state.v1.json')));
  assert.ok(existsSync(join(runDir(id), '3-review', 'plan-final.md')), '旧的阶段目录原样保留');
  assert.ok(existsSync(join(runDir(id), 'stages', 'brief', 'chat.md')));
  // 第二次读就是新格式了，不会再转一遍
  assert.deepEqual(await loadRun(id), JSON.parse(JSON.stringify(run)));
  const desk = new ScriptedDesk({ answers: [] });
  await drive(run, desk);
  assert.equal(desk.cards.length, 0);
});

test('旧版状态文件损坏：报错带运行编号，原文件不变，不留下半个新目录', async () => {
  const { id } = plant('at-brief');
  const broken = JSON.stringify({ id, stage: 'plan' });
  writeFileSync(join(runDir(id), 'state.json'), broken);
  await assert.rejects(loadRun(id), new RegExp(`运行 ${id} 是旧版格式，转换失败`));
  assert.equal(readFileSync(join(runDir(id), 'state.json'), 'utf8'), broken);
  assert.ok(!existsSync(join(runDir(id), 'stages')) && !existsSync(join(runDir(id), 'template')) && !existsSync(join(runDir(id), 'state.v1.json')));
});

test('旧版运行带着「附意见重出」的意见退出：转换后意见还在', async () => {
  const { id } = plant('at-brief');
  const f = join(runDir(id), 'state.json');
  writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), stage: 'plan', planFeedback: '更细一点', verifyAttempt: 2 }));
  const run = await loadRun(id);
  assert.equal(run.nodes.plan.feedback, '更细一点');
  assert.equal(run.loops.fix.iter, 1, '主笔还没开始，轮次从 1 算起');
});
