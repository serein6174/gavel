// 走接口的模型：起一个本地的假接口，检查请求格式、续接、格式重试、花费统计和角色绑定规则。
import './env.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { callAgent } from '../../src/agents.ts';
import { cleanApiModel, registerApiModels } from '../../src/models.ts';
import { codePack } from '../../src/packs/code/index.ts';
import { BUILTIN_TEMPLATES } from '../../src/paths.ts';
import { loadTemplate } from '../../src/template/load.ts';
import { checkBindings, resolveRoles } from '../../src/template/validate.ts';

const requests: any[] = [];
let replies: string[] = [];
// 想让接口原样返回某个状态码和内容时往这里放
const raw: { status: number; body: string }[] = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    requests.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
    // 有的接口报错时会把请求头回显出来
    if (req.headers.authorization !== 'Bearer sk-test') { res.writeHead(401).end(`{"error":"bad key ${req.headers.authorization}"}`); return; }
    const forced = raw.shift();
    if (forced) { res.writeHead(forced.status, { 'content-type': 'text/plain' }).end(forced.body); return; }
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

test('缺了必填字段算不合格，会重试；一直不合格就报错，并带上已经花掉的钱', async () => {
  const schema = { type: 'object', required: ['final_plan'] };
  replies = ['{"foo":1}', '{"final_plan":"好"}'];
  assert.deepEqual((await call({ schema })).structured, { final_plan: '好' });
  replies = ['{"foo":1}', '{"foo":1}', '{"foo":1}'];
  const e: any = await call({ schema }).catch((x) => x);
  assert.match(e.message, /连续 3 次没有按格式输出：缺少字段 final_plan/);
  assert.equal(e.costUsd, (3 * (1000 * 1 + 500 * 2)) / 1e6);
});

test('接口返回 200 但没有内容、返回网页、回显密钥：都报得清楚，密钥不外泄', async () => {
  raw.push({ status: 200, body: '{"error":{"message":"quota"}}' });
  await assert.rejects(call(), /模型 deepseek 的接口没有返回内容：.*quota/);
  raw.push({ status: 200, body: '<html>502 Bad Gateway</html>' });
  await assert.rejects(call(), /模型 deepseek 的接口返回的不是 JSON/);
  process.env.TEST_API_KEY = 'sk-wrong-secret';
  const e: any = await call().catch((x) => x);
  process.env.TEST_API_KEY = 'sk-test';
  assert.match(e.message, /接口返回 401/);
  assert.ok(!e.message.includes('sk-wrong-secret') && e.message.includes('***'));
});

test('接口不认 response_format 时去掉再试', async () => {
  requests.length = 0;
  raw.push({ status: 400, body: '{"error":"response_format not supported"}' });
  replies = ['{"a":1}'];
  assert.deepEqual((await call({ schema: { type: 'object' } })).structured, { a: 1 });
  assert.ok(requests[0].body.response_format && !requests[1].body.response_format);
});

test('登记接口模型时的检查和整理', () => {
  assert.deepEqual(cleanApiModel({ name: ' deepseek ', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }),
    { name: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', keyEnv: 'GAVEL_KEY_DEEPSEEK' });
  assert.deepEqual(cleanApiModel({ name: 'my.gpt-4', baseUrl: 'http://127.0.0.1:8000/v1', model: 'gpt', keyEnv: 'MY_KEY', vendor: 'openai', priceIn: 2.5, priceOut: '10' as any, keyEnc: 'abc' }),
    { name: 'my.gpt-4', baseUrl: 'http://127.0.0.1:8000/v1', model: 'gpt', keyEnv: 'MY_KEY', keyEnc: 'abc', vendor: 'openai', priceIn: 2.5, priceOut: 10 });
  assert.throws(() => cleanApiModel({ name: 'claude', baseUrl: 'https://x/v1', model: 'm' }), /claude 是自带的命令行代理/);
  assert.throws(() => cleanApiModel({ name: 'My Model', baseUrl: 'https://x/v1', model: 'm' }), /名字只能用小写字母/);
  assert.throws(() => cleanApiModel({ name: 'a', baseUrl: 'api.x.com', model: 'm' }), /接口地址要以 http/);
  assert.throws(() => cleanApiModel({ name: 'a', baseUrl: 'https://x/v1', model: ' ' }), /要填发给接口的模型名/);
  assert.throws(() => cleanApiModel({ name: 'a', baseUrl: 'https://x/v1', model: 'm', priceIn: 'abc' as any }), /输入价格要填不小于 0 的数字/);
  assert.throws(() => cleanApiModel({ name: 'a', baseUrl: 'https://x/v1', model: 'm', keyEnv: 'bad name' }), /环境变量名只能用/);
});
