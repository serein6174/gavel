// 拆分并行：拆任务 → 几条任务同时做、单独复核 → 集成（含冲突）→ 打回指定任务 → 整体复核 → 合并。
import './env.ts';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRun, drive } from '../../src/engine/driver.ts';
import { checkTasks, overlaps, parseTasks, renderTasks, type TaskList } from '../../src/tasks.ts';
import { makeRepo, readCalls, useFakeWith, type FakeResponse } from './helpers.ts';
import { ScriptedDesk } from './scripted-desk.ts';

const list: TaskList = {
  notes: '各自一个文件；T4、T5 都要在 README 里加一行。',
  // 同时最多做 3 条：T4、T5 排在前面，和 T1 一起开始，才会在集成时冲突
  tasks: [
    { id: 'T4', title: 'README 甲', goal: '在 README 末尾加一行甲', files: ['README.md'], depends: [], acceptance: ['有甲'] },
    { id: 'T5', title: 'README 乙', goal: '在 README 末尾加一行乙', files: ['README.md'], depends: [], acceptance: ['有乙'] },
    { id: 'T1', title: '加 a', goal: '新建 a.js', files: ['a.js'], depends: [], acceptance: ['a.js 导出 a'] },
    { id: 'T2', title: '加 b', goal: '新建 b.js', files: ['b.js'], depends: [], acceptance: ['b.js 导出 b'] },
    { id: 'T3', title: '加 c', goal: '新建 c.js，用到 a', files: ['c.js'], depends: ['T1'], acceptance: ['c.js 调用 a'] },
  ],
};
const pass = { verdict: 'pass', summary: '通过。', items: [{ id: 'A1', title: '验收', status: 'pass', evidence: '看过了' }], issues: [] };
const fail = { verdict: 'fail', summary: 'b 写错了。', items: [{ id: 'A1', title: 'b.js 导出 b', status: 'fail', evidence: 'b.js 导出的是 x' }], issues: ['把导出改成 b'] };

const script = (base: FakeResponse[]): FakeResponse[] => [
  { when: '负责把一个需求拆成几条', structured: list },
  { when: '你负责的任务：T1', writes: { 'a.js': 'export const a = 1;\n' }, text: 'T1 完成' },
  { when: '你负责的任务：T2', writes: { 'b.js': 'export const x = 2;\n' }, text: 'T2 完成' },
  { when: '你负责的任务：T3', writes: { 'c.js': "import { a } from './a.js';\n" }, text: 'T3 完成' },
  { when: '你负责的任务：T4', writes: { 'README.md': '# 测试仓库\n甲\n' }, text: 'T4 完成' },
  { when: '你负责的任务：T5', writes: { 'README.md': '# 测试仓库\n乙\n' }, text: 'T5 完成' },
  { when: '你负责的任务 T2 复核没有通过', writes: { 'b.js': 'export const b = 2;\n' }, text: 'T2 已修' },
  { when: '你负责的任务 T1 复核没有通过', writes: { 'a.js': 'export const a = 11;\n' }, text: 'T1 按意见改了' },
  { when: '出现了冲突', writes: { 'README.md': '# 测试仓库\n甲\n乙\n' }, text: '冲突已解决' },
  { when: '要复核的任务：T2', times: 1, structured: fail },
  { when: '要复核的任务：', structured: pass },
  ...base,
];

test('拆分并行：任务同时做、单独复核、依赖排先后、冲突交给主笔解决；只打回指定任务；最后整体复核并合并', async () => {
  const repo = makeRepo();
  const fake = useFakeWith(script);
  const run = await createRun(repo, '加三个模块和两行说明', 'split');
  const desk = new ScriptedDesk({
    chat: [null],
    answers: [
      { title: '方向简报', answer: { key: 'y' } },
      { title: '拆分（5 条任务）', answer: { key: 'y' } },
      { title: '主笔产出', answer: { key: 'k', issues: ['T1 加 a（已集成）'], text: '把 a 改成 11' } },
      { title: '主笔产出', answer: { key: 'y' } },
      { title: '整体复核结论', answer: { key: 'y' } },
      { title: '合并到仓库', answer: { key: 'y' } },
    ],
  });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);

  // 拆分卡上提醒了 README.md 会被两条同时进行的任务改
  assert.match(JSON.stringify(desk.cards[1]), /任务清单/);
  // 主笔卡片：列出每条任务的状态，可以打回指定任务
  assert.ok(desk.cards[2].actions.includes('打回指定任务'));
  assert.deepEqual(desk.cards[2].issues, ['T4 README 甲（已集成）', 'T5 README 乙（已集成）', 'T1 加 a（已集成）', 'T2 加 b（已集成）', 'T3 加 c（已集成）']);

  const calls = readCalls(fake);
  const prompts = calls.map((c) => c.prompt);
  const at = (s: string) => prompts.findIndex((p) => p.includes(s));
  // T3 依赖 T1：T1 集成之后才开始，并且是从带着 a.js 的版本开始的
  const t3 = calls.find((c) => c.prompt.includes('你负责的任务：T3'))!;
  assert.ok(at('你负责的任务：T3') > at('要复核的任务：T1'));
  assert.ok(existsSync(join(t3.cwd, 'a.js')), 'T3 的工作区里应该已经有 T1 的改动');
  // T2 第一次复核没过，退回它自己的主笔修，续接它自己的会话
  const t2fix = calls.find((c) => c.prompt.includes('你负责的任务 T2 复核没有通过'))!;
  assert.match(t2fix.prompt, /b\.js 导出的是 x/);
  assert.ok(t2fix.resume);
  // T4、T5 改了同一个文件：集成时冲突，交给主笔在主工作区里解决
  assert.ok(prompts.some((p) => p.includes('出现了冲突') && p.includes('README.md')));
  // 打回 T1：只重做 T1，带着用户的意见，其他任务没有重做
  const t1fix = calls.find((c) => c.prompt.includes('你负责的任务 T1 复核没有通过'))!;
  assert.match(t1fix.prompt, /把 a 改成 11/);
  assert.equal(prompts.filter((p) => p.includes('你负责的任务：T2')).length, 1);

  // 合并进仓库的是全部任务集成后的结果
  assert.equal(readFileSync(join(repo, 'a.js'), 'utf8'), 'export const a = 11;\n');
  assert.equal(readFileSync(join(repo, 'b.js'), 'utf8'), 'export const b = 2;\n');
  assert.ok(existsSync(join(repo, 'c.js')));
  assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), '# 测试仓库\n甲\n乙\n');
  assert.ok(run.decisions.some((d) => d.action === 'send-back-tasks' && d.note?.startsWith('T1')));
});

test('任务清单：改过的 Markdown 读得回来；查出循环依赖和同时改同一个文件', () => {
  assert.deepEqual(parseTasks(renderTasks(list)), list);
  assert.deepEqual(overlaps(list), [{ file: 'README.md', tasks: ['T4', 'T5'] }]);
  // 排了先后就不算冲突
  assert.deepEqual(overlaps({ ...list, tasks: list.tasks.map((t) => (t.id === 'T5' ? { ...t, depends: ['T4'] } : t)) }), []);
  const byId = (id: string) => list.tasks.find((t) => t.id === id)!;
  assert.throws(() => checkTasks({ notes: '', tasks: [{ ...byId('T1'), depends: ['T2'] }, { ...byId('T2'), depends: ['T1'] }] }), /循环依赖/);
  assert.throws(() => checkTasks({ notes: '', tasks: [{ ...byId('T1'), depends: ['T9'] }] }), /T9 不存在/);
});

test('只拍板方向，拆分、子任务修复、整体复核和保留成果自动进行', async () => {
  const repo = makeRepo();
  useFakeWith((base) => script(base).map((response) =>
    response.structured === list ? { ...response, structured: { notes: '', tasks: list.tasks.slice(2) } } : response,
  ).filter((response) => !(response.when === '你是复核工程师' && response.times === 1)));
  const run = await createRun(repo, '加三个模块', 'split', {}, {
    decisionsByStage: { brief: 'manual', tasks: 'on-issue', exec: 'on-issue', verify: 'auto', merge: 'finish' },
  });
  const desk = new ScriptedDesk({ chat: [null], answers: [{ title: '方向简报', answer: { key: 'y' } }] });
  await drive(run, desk);
  assert.ok(run.done && desk.exhausted);
  assert.equal(desk.cards.length, 1);
  assert.deepEqual(run.decisions.map(({ stage, auto }) => [stage, Boolean(auto)]), [
    ['brief', false], ['tasks', true], ['exec', true], ['verify', true], ['merge', true],
  ]);
  assert.ok(existsSync(join(run.workspace.path, 'c.js')));
});
