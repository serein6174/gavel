// 模板引擎跑默认五步，卡片和模型调用必须和旧引擎的基线一致。
import './env.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRun, drive } from '../../src/engine/driver.ts';
import { golden, makeRepo, normalize, readCalls, useFake } from './helpers.ts';
import { ScriptedDesk, type ScriptedAnswer } from './scripted-desk.ts';

const REQUEST = '加一个问候函数';

// 评审的甲乙顺序是随机的，固定下来基线才稳定
Math.random = () => 0.1;

async function scenario(name: string, chat: (string | null)[], answers: ScriptedAnswer[]) {
  const repo = makeRepo();
  const script = useFake('default');
  const run = await createRun(repo, REQUEST);
  const desk = new ScriptedDesk({ chat, answers });
  await drive(run, desk);
  assert.ok(desk.exhausted, '答案脚本没有用完，流程提前结束了');
  assert.equal(run.done, true);
  const actual = normalize(
    {
      // 经批准的变化：合并有了自己的积木编号，决策也记在它名下
      cards: desk.cards.map((c) => (c.stage === 'merge' ? { ...c, stage: 'done' } : c)),
      calls: readCalls(script),
      decisions: run.decisions.map((d) => [d.stage === 'merge' ? 'verify' : d.stage, d.action]),
      notices: desk.notices,
    },
    { repo, runId: run.id, worktree: run.workspace.path },
  );
  assert.deepEqual(actual, golden(name, actual));
}

test('默认五步：一路通过（对照旧引擎基线）', () =>
  scenario('default-happy', ['再想想', null], [
    { title: '方向简报', answer: { key: 'y' } },
    { title: '两份方案', answer: { key: 'y' } },
    { title: '定稿方案', answer: { key: 'y' } },
    { title: '主笔产出', answer: { key: 'y' } },
    { title: '复核结论', answer: { key: 'y' } },
    { title: '合并到仓库', answer: { key: 'n' } },
  ]));

test('默认五步：绕路（对照旧引擎基线）', () =>
  scenario('default-detours', [null, null], [
    { title: '方向简报', answer: { key: 'e' }, write: '# 改过的简报\n\n## 验收标准\n- **AC1** 手写的验收标准\n' },
    { title: '方向简报', answer: { key: 'y' } },
    { title: '两份方案', answer: { key: 'r', text: '更细一点' } },
    { title: '两份方案', answer: { key: 'na' } },
    { title: '定稿方案', answer: { key: 'b', stage: 'plan' } },
    { title: '两份方案', answer: { key: 'y' } },
    { title: '定稿方案', answer: { key: 'use:A' } },
    { title: '定稿方案', answer: { key: 'r', text: '重评' } },
    { title: '定稿方案', answer: { key: 'y' } },
    { title: '主笔产出', answer: { key: 'r', text: '补测试' } },
    { title: '主笔产出', answer: { key: 'y' } },
    { title: '复核结论', answer: { key: 'f', issues: ['补一个覆盖 greet 的测试'], text: '尽快' } },
    { title: '主笔产出', answer: { key: 'y' } },
    { title: '复核结论', answer: { key: 'y' } },
    { title: '合并到仓库', answer: { key: 'n' } },
  ]));
