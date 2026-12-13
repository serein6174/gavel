// 一句话生成流程：写错了把检查结果交回去让模型改；改对了就停；改不对最多试 3 次。
import './env.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentCall } from '../../src/agents.ts';
import { codePack } from '../../src/packs/code/index.ts';
import { extractYaml, generateTemplate } from '../../src/template/generate.ts';

const good = `gavel: 1
name: 先测再审
params:
  request: { type: text, label: 需求 }
roles:
  author:   { default: claude, label: 主笔 }
  reviewer: { default: codex, label: 复核 }
stages:
  - { id: exec, name: 主笔, kind: execute, role: author, access: write, inputs: [params.request], system: builtin:execute-system, prompt: builtin:execute-from-request, fix: builtin:fix, output: { type: changeset }, gate: always }
  - { id: verify, name: 复核, kind: verify, role: reviewer, access: read+run, inputs: [params.request, exec], system: builtin:verify-system, prompt: builtin:verify-from-request, output: { type: findings }, gate: always }
  - { id: merge, name: 合并, kind: deliver, inputs: [exec], action: merge, gate: always }
`;
// 少了 fix 提示词，还用了不存在的产出类型
const bad = good.replace(' fix: builtin:fix,', '').replace('type: findings', 'type: report');

test('写错了交回检查结果，第二次改对；提示词里带着写法参考', async () => {
  const calls: AgentCall[] = [];
  const replies = [`好的：\n\`\`\`yaml\n${bad}\`\`\`\n`, `\`\`\`yaml\n${good}\`\`\``];
  const r = await generateTemplate({ request: '主笔改完换模型复核', model: 'claude' }, codePack, async (c) => { calls.push(c); return { text: replies.shift()!, sessionId: 's1' }; });
  assert.equal(r.tries, 2);
  assert.ok(r.check.ok);
  assert.equal(r.text, good);
  assert.match(calls[0].system ?? '', /流程模板写法参考/);
  assert.match(calls[0].prompt, /主笔改完换模型复核/);
  // 第二次续接同一个会话，只说哪里错了
  assert.equal(calls[1].resume, 's1');
  assert.equal(calls[1].system, undefined);
  assert.match(calls[1].prompt, /缺少提示词 fix/);
  assert.match(calls[1].prompt, /没有产物类型 report/);
});

test('一直写不对：试 3 次后把最后一版和问题交给用户；在已有模板基础上改时把原文给它', async () => {
  const calls: AgentCall[] = [];
  const r = await generateTemplate({ request: '加一步跑测试', model: 'codex', base: good }, codePack, async (c) => { calls.push(c); return { text: bad, sessionId: 's2' }; });
  assert.equal(r.tries, 3);
  assert.equal(calls.length, 3);
  assert.ok(!r.check.ok);
  assert.match(calls[0].prompt, /在下面这份模板的基础上修改[\s\S]*name: 先测再审[\s\S]*要改成：加一步跑测试/);
  await assert.rejects(generateTemplate({ request: ' ', model: 'claude' }, codePack, async () => ({ text: '' })), /想要什么样的流程/);
});

test('从回复里取出 YAML', () => {
  assert.equal(extractYaml('说明\n```yaml\na: 1\n```\n后记'), 'a: 1\n');
  assert.equal(extractYaml('a: 1'), 'a: 1\n');
});
