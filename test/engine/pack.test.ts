// 提示词搬成模板文件后，渲染结果必须和原来的函数逐字节相同。
import './env.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codePack } from '../../src/packs/code/index.ts';
import { renderPrompt } from '../../src/packs/types.ts';
import * as P from '../../src/prompts.ts';

const p = codePack.prompts;
const B = '# 简报\n\n- **AC1** 一条{{不是变量}}';
const PLAN = '# 定稿\n- S1';
const LOG = '# 第 1 轮\n\n做完了';
const F = '再细一点';

test('系统提示词和不带变量的提示词', () => {
  assert.equal(p['brief-system'], P.BRIEF_SYSTEM);
  assert.equal(p['brief-finalize'], P.BRIEF_FINALIZE);
  assert.equal(p['plan-system'], P.PLAN_SYSTEM);
  assert.equal(p['execute-system'], P.EXEC_SYSTEM);
  assert.equal(p['verify-system'], P.VERIFY_SYSTEM);
  assert.equal(renderPrompt(p['judge-system'], { count: '两' }), P.REVIEW_SYSTEM);
});

test('规划：有无意见', () => {
  const vars = { input1: B, 'input1.label': '方向简报' };
  assert.equal(renderPrompt(p['plan'], vars), P.planPrompt(B));
  assert.equal(renderPrompt(p['plan'], { ...vars, feedback: F }), P.planPrompt(B, F));
});

test('评审：有无意见', () => {
  const vars = {
    inputs: `## 方向简报\n${B}`,
    candidates: '## 方案甲\n甲的内容\n\n## 方案乙\n乙的内容',
    names: '甲 / 乙', count: '两', marks: '【甲】【乙】',
  };
  assert.equal(renderPrompt(p['judge-merge'], vars), P.reviewPrompt(B, '甲的内容', '乙的内容'));
  assert.equal(renderPrompt(p['judge-merge'], { ...vars, feedback: F }), P.reviewPrompt(B, '甲的内容', '乙的内容', F));
});

test('主笔、修复、复核', () => {
  assert.equal(renderPrompt(p['execute'], { inputs: `## 方向简报\n${B}\n\n## 定稿方案\n${PLAN}` }), P.execPrompt(B, PLAN));
  assert.equal(renderPrompt(p['fix'], { feedback: F }), P.fixPrompt(F));
  assert.equal(
    renderPrompt(p['verify'], { inputs: `## 方向简报\n${B}\n\n## 定稿方案\n${PLAN}\n\n## 主笔的执行日志\n${LOG}`, base: 'abc123' }),
    P.verifyPrompt(B, PLAN, LOG, 'abc123'),
  );
});

test('输出格式与渲染', () => {
  assert.deepEqual(codePack.types.brief.schema, P.briefSchema);
  assert.deepEqual(codePack.types.findings.schema, P.verifySchema);
  assert.deepEqual(codePack.judge.schema(['jia', 'yi'], ['甲', '乙']), P.reviewSchema);
  const brief = { title: 't', goal: 'g', background: 'b', decided: 'd', constraints: [], non_goals: ['x'], acceptance: [{ id: 'AC1', text: 'a' }] };
  assert.equal(codePack.types.brief.render!(brief), P.renderBrief(brief));
  const verify = { verdict: 'fail', summary: 's', items: [{ id: 'AC1', title: 't', status: 'fail', evidence: 'e\nf' }], issues: ['i'] };
  assert.equal(codePack.types.findings.render!(verify), P.renderVerify(verify));
  const review = { scores: [{ criterion: 'c', jia: 8, yi: 7, note: 'n' }], recommendation: '合并', rationale: 'r', final_plan: 'fp' };
  const map = { 甲: 'B', 乙: 'A' };
  assert.equal(codePack.judge.render(review, ['jia', 'yi'], ['甲', '乙'], map), P.renderReview(review, map));
  assert.equal(codePack.judge.final(review), 'fp');
});

test('三份候选时评分多一列', () => {
  const schema: any = codePack.judge.schema(['jia', 'yi', 'bing'], ['甲', '乙', '丙']);
  assert.deepEqual(schema.properties.scores.items.required, ['criterion', 'jia', 'yi', 'bing', 'note']);
  assert.deepEqual(schema.properties.recommendation.enum, ['甲', '乙', '丙', '合并']);
});

test('模板里用到没提供的变量会报错；填进去的值不再被解析', () => {
  assert.throws(() => renderPrompt('{{missing}}', {}), /missing/);
  assert.equal(renderPrompt('a{{x}}b', { x: '{{y}}' }), 'a{{y}}b');
  assert.equal(renderPrompt('a{{#f}}[{{f}}]{{/f}}b', {}), 'ab');
  assert.equal(renderPrompt('a{{#f}}[{{f}}]{{/f}}b', { f: '1' }), 'a[1]b');
});
