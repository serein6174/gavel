// 图上编辑流程：每个操作改完都还是一份合法的模板；手写的注释留着；删掉、改名时别处的引用跟着变。
import './env.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { codePack } from '../../src/packs/code/index.ts';
import { insertStage, moveStage, removeRole, removeStage, setRole, unwrapLoop, updateStage, wrapLoop } from '../../src/template/edit.ts';
import { checkTemplateText } from '../../src/template/manage.ts';

const quick = readFileSync(join(import.meta.dirname, '..', '..', 'templates', 'quick', 'template.yaml'), 'utf8');
const ok = async (text: string) => {
  const r = await checkTemplateText(null, text, codePack);
  assert.ok(r.ok, r.ok ? '' : r.issues.map((i) => i.message).join('；'));
  return r.ok ? r : null!;
};
const names = (r: Awaited<ReturnType<typeof ok>>) => r.outline.flatMap((n) => (n.type === 'loop' ? n.children : [n])).map((n) => n.name);

test('在小改动前面插入对话、各出一份、评审：每一步插完都是合法模板，注释还在', async () => {
  let t = insertStage(quick, { parent: null, index: 0 }, 'chat').text;
  await ok(t);
  t = insertStage(t, { parent: null, index: 1 }, 'parallel').text;
  await ok(t);
  t = insertStage(t, { parent: null, index: 2 }, 'judge').text;
  const r = await ok(t);
  assert.deepEqual(names(r), ['对话', '各出一份', '评审', '主笔', '复核', '合并']);
  assert.match(t, /# 同一项连续两轮没修好时换它来修/);
  // 用到的角色自动加上
  assert.match(t, /planner_b: \{ default: codex/);
  // 评审只能放在「各出一份」后面
  assert.throws(() => insertStage(quick, { parent: null, index: 0 }, 'judge'), /各出一份/);
  // 只能有一个主笔
  assert.throws(() => insertStage(quick, { parent: null, index: 0 }, 'execute'), /只能有一个主笔/);
});

test('在循环里插入运行测试：自动接在主笔后面；删掉复核后循环跟着测试走；删光了检查就拆掉循环', async () => {
  const { text, id } = insertStage(quick, { parent: 'fix', index: 1 }, 'run');
  assert.equal(id, 'tests');
  await ok(text);
  const noVerify = removeStage(text, 'verify');
  const r = await ok(noVerify);
  assert.deepEqual(names(r), ['主笔', '运行测试', '合并']);
  assert.match(text, /until: verify\.passed and tests\.passed/);
  assert.match(noVerify, /until: tests\.passed/);
  assert.equal(r.outline[0].type, 'loop');
  const r2 = await ok(removeStage(quick, 'verify'));
  assert.equal(r2.outline.some((n) => n.type === 'loop'), false);
});

test('改编号、改名字、改何时确认；别处对它的引用跟着改', async () => {
  const t = updateStage(quick, 'exec', { id: 'write', name: '动手', gate: 'on-issue' });
  const r = await ok(t);
  assert.deepEqual(names(r), ['动手', '复核', '合并']);
  assert.match(t, /to: write/);
  assert.match(t, /inputs: \[ ?write ?\]/);
  assert.match(t, /gate: on-issue/);
});

test('拆掉循环再包回去；左右移动', async () => {
  const flat = unwrapLoop(quick, 'fix');
  const r = await ok(flat);
  assert.equal(r.outline.some((n) => n.type === 'loop'), false);
  const back = wrapLoop(flat, ['exec', 'verify']);
  const r2 = await ok(back.text);
  assert.equal(r2.outline[0].type, 'loop');
  assert.throws(() => wrapLoop(flat, ['exec']), /复核或运行测试/);
  assert.throws(() => wrapLoop(flat, ['exec', 'merge']), /连在一起/);
  // 移动后不合法（复核排到主笔前面）由检查指出，不在这里拦
  const moved = moveStage(quick, 'verify', -1);
  const c = await checkTemplateText(null, moved, codePack);
  assert.equal(c.ok, false);
});

test('增改角色；还在用的角色不能删', async () => {
  let t = setRole(quick, 'second', { label: '第二意见', default: 'gemini' });
  t = updateStage(t, 'verify', { role: 'second' });
  await ok(t);
  assert.throws(() => removeRole(t, 'second'), /还有步骤在用角色 second/);
  t = removeRole(t, 'reviewer');
  await ok(t);
  assert.doesNotMatch(t, /reviewer:/);
  assert.throws(() => setRole(quick, '坏名字', { default: 'claude' }), /角色编号/);
});

test('写回时原来一行的写法保持一行，没改到的部分原样不动', () => {
  const t = updateStage(quick, 'verify', { name: '交叉复核' });
  assert.match(t, /^ {2}- \{ differ: \[ ?author, reviewer ?\], by: model, level: prefer, message: 注意：复核与主笔是同一个模型 \}$/m);
  assert.equal(t.split('\n').length, quick.split('\n').length);
});
