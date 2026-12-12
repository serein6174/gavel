// 走接口的模型：起一个本地的假接口，检查请求格式、续接、格式重试、花费统计和角色绑定规则。
import './env.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { callAgent } from '../../src/agents.ts';
import { registerApiModels } from '../../src/models.ts';
import { codePack } from '../../src/packs/code/index.ts';
import { BUILTIN_TEMPLATES } from '../../src/paths.ts';
import { loadTemplate } from '../../src/template/load.ts';
import { checkBindings, resolveRoles } from '../../src/template/validate.ts';

const requests: any[] = [];
let replies: string[] = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    requests.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
    if (req.headers.authorization !== 'Bearer sk-test') { res.writeHead(401).end('{"error":"bad key"}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: replies.shift() ?? '好的' } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } }));
  });
});

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  process.env.TEST_API_KEY = 'sk-test';
  registerApiModels([{ name: 'deepseek', baseUrl: `http://127.0.0.1:${port}/v1/`, model: 'deepseek-chat', keyEnv: 'TEST_API_KEY', priceIn: 1, priceOut: 2 }]);
});
after(() => { server.close(); registerApiModels([]); });

const call = (over: Record<string, unknown> = {}) => callAgent({ agent: 'deepseek', cwd: '/', access: 'none', prompt: '你好', ...over } as any);

test('请求格式、花费统计、续接对话', async () => {
  requests.length = 0;
  replies = ['第一句', '第二句'];
  const a = await call({ system: '你是评审' });
  assert.equal(a.text, '第一句');
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.deepEqual(requests[0].body, { model: 'deepseek-chat', messages: [{ role: 'system', content: '你是评审' }, { role: 'user', content: '你好' }] });
  assert.equal(a.costUsd, (1000 * 1 + 500 * 2) / 1e6);

  const b = await call({ prompt: '再说一句', resume: a.sessionId });
  assert.equal(b.sessionId, a.sessionId);
  assert.deepEqual(requests[1].body.messages.map((m: any) => m.role), ['system', 'user', 'assistant', 'user']);
  assert.equal(requests[1].body.messages[2].content, '第一句');
});

test('要求结构化输出：能从代码块里取出 JSON；不合格时重试', async () => {
  requests.length = 0;
  replies = ['这是结果：\n```json\n{"verdict":"pass"}\n```'];
  const a = await call({ schema: { type: 'object' } });
  assert.deepEqual(a.structured, { verdict: 'pass' });
  assert.match(requests[0].body.messages[0].content, /只输出一个 JSON 对象/);

  replies = ['我想想', '{"verdict":"fail"}'];
  const b = await call({ schema: { type: 'object' } });
  assert.deepEqual(b.structured, { verdict: 'fail' });

  replies = ['不', '不', '不'];
  await assert.rejects(call({ schema: { type: 'object' } }), /连续 3 次没有按格式输出/);
});

test('密钥没设、接口报错、让它碰仓库：都给出说得清的错误', async () => {
  process.env.TEST_API_KEY = '';
  await assert.rejects(call(), /需要环境变量 TEST_API_KEY 里的密钥/);
  process.env.TEST_API_KEY = 'wrong';
  await assert.rejects(call(), /接口返回 401/);
  process.env.TEST_API_KEY = 'sk-test';
  await assert.rejects(call({ access: 'write' }), /不能读写仓库/);
  await assert.rejects(callAgent({ agent: 'nobody', cwd: '/', access: 'none', prompt: 'x' }), /不认识的模型 nobody/);
});

test('角色绑定：接口模型不能当主笔和复核；当评审可以，但提醒它读不了仓库', async () => {
  const t = await loadTemplate(join(BUILTIN_TEMPLATES, 'default'), codePack);
  const asJudge = checkBindings(t, resolveRoles(t, { judge: 'deepseek' }));
  assert.deepEqual(asJudge.errors, []);
  assert.match(asJudge.warnings[0], /评审 选的 deepseek 走的是接口，读不了仓库/);
  const asAuthor = checkBindings(t, resolveRoles(t, { author: 'deepseek' }));
  assert.match(asAuthor.errors[0], /「主笔」要在工作区里干活/);
  assert.match(checkBindings(t, resolveRoles(t, { reviewer: 'deepseek' })).errors[0], /「复核」要在工作区里干活/);
});
