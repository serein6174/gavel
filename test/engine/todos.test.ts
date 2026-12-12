// 待办：记下、列出、跑、删；复核时把问题留作待办。
import './env.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRun, drive } from '../../src/engine/driver.ts';
import { addTodo, listTodos, removeTodo, updateTodo } from '../../src/todos.ts';
import { makeRepo, readCalls, useFake, useFakeWith } from './helpers.ts';
import { ScriptedDesk } from './scripted-desk.ts';

const BIN = join(import.meta.dirname, '..', '..', 'bin', 'gavel');
const gavel = (args: string[], input = '') => {
  const r = spawnSync(BIN, args, { input, encoding: 'utf8', env: process.env });
  return { code: r.status, out: (r.stdout + r.stderr).replace(/\x1B\[\d+m/g, '') };
};

test('记下、改、删；同时加几条不互相盖掉', async () => {
  const before = (await listTodos()).length;
  const made = await Promise.all(['一', '二', '三'].map((text) => addTodo({ text, repo: '/r' })));
  assert.equal((await listTodos()).length, before + 3);
  assert.equal(new Set(made.map((t) => t.id)).size, 3);
  await updateTodo(made[0].id, { runId: 'r1' });
  assert.equal((await listTodos()).find((t) => t.id === made[0].id)!.runId, 'r1');
  for (const t of made) await removeTodo(t.id);
  assert.equal((await listTodos()).length, before);
  assert.throws(() => addTodo({ text: '  ', repo: '/r' }), /内容是空的/);
  await assert.rejects(removeTodo('nope'), /没有编号为 nope 的待办/);
});

test('复核时把问题留作待办：每条问题一条，记完回到同一张卡', async () => {
  const repo = makeRepo();
  useFake('default');
  const run = await createRun(repo, '加一个问候函数', 'quick');
  const desk = new ScriptedDesk({ answers: [
    { title: '主笔产出', answer: { key: 'y' } },
    { title: '复核结论', answer: { key: 't', issues: ['README 里加用法说明'] } },
    { title: '复核结论', answer: { key: 'y' } },
    { title: '合并到仓库', answer: { key: 'n' } },
  ] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  assert.ok(desk.cards[1].actions.includes('把问题留作待办（这次不修）'));
  const mine = (await listTodos()).filter((t) => t.source?.runId === run.id);
  assert.deepEqual(mine.map((t) => [t.text, t.repo, t.templateId, t.source?.stage]), [['README 里加用法说明', repo, 'quick', 'verify']]);
  assert.ok(run.decisions.some((d) => d.action === 'to-todo'));
  assert.ok(desk.notices.some((n) => n.text === '已留作待办 1 条'));
});

test('命令行：todo add / list / run / rm', () => {
  const repo = makeRepo();
  const added = gavel(['todo', 'add', repo, '把问候语改成你好', '--template', 'quick']);
  assert.equal(added.code, 0, added.out);
  const id = /已记下：(\S+)/.exec(added.out)![1];
  assert.match(gavel(['todo', 'list']).out, new RegExp(`${id} {2}未开始 {2}gavel-test-repo-\\S+ {2}把问候语改成你好`));
  // 写文档的待办放在普通文件夹里，所以不要求是 git 仓库，只要求文件夹存在
  assert.match(gavel(['todo', 'add', '/no/such/dir', 'x']).out, /不是一个文件夹/);

  const script = useFakeWith((rs) => rs.filter((r) => !(r.when === '你是复核工程师' && r.times === 1)));
  // 只喂主笔卡的答案：复核跑完后输入结束，运行停在复核
  const first = gavel(['todo', 'run', id], 'y\n');
  assert.match(first.out, /模板 quick[\s\S]*拍板：主笔产出/);
  assert.equal(readCalls(script)[0].prompt.includes('把问候语改成你好'), true);
  assert.match(gavel(['todo', 'list']).out, new RegExp(`${id} {2}进行中（复核）`));
  assert.match(gavel(['todo', 'run', id]).out, /这条待办已经跑过了（运行 \S+），用 gavel resume/);

  assert.equal(gavel(['resume'], 'y\nn\n').code, 0);
  assert.match(gavel(['todo', 'list']).out, new RegExp(`${id} {2}已完成`));
  assert.equal(gavel(['todo', 'rm', id]).code, 0);
  assert.ok(!gavel(['todo', 'list']).out.includes(id));
});
