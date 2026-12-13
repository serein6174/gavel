// 订阅（命令行）下面可以选模型；gemini 命令行的调用方式。
import './env.ts';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { callAgent, commands } from '../../src/agents.ts';
import { cleanCliModels, modelInfo, modelNames, registerApiModels } from '../../src/models.ts';

test('命令行下面填了模型：多出「命令行/模型」的选项，厂商不变；写法不对的丢掉', () => {
  registerApiModels([], [], cleanCliModels({ claude: ['opus', ' sonnet ', 'opus', 'a b'], gemini: ['gemini-2.5-pro'], other: ['x'] }));
  assert.deepEqual(modelNames(), ['claude', 'claude/opus', 'claude/sonnet', 'codex', 'gemini', 'gemini/gemini-2.5-pro']);
  assert.deepEqual(modelInfo('claude/opus'), { name: 'claude/opus', vendor: 'anthropic', tools: true, cli: 'claude', model: 'opus' });
  assert.equal(modelInfo('gemini')!.vendor, 'google');
  registerApiModels();
  assert.deepEqual(modelNames(), ['claude', 'codex', 'gemini']);
});

// 一个冒充 gemini 的脚本：把收到的参数和输入记下来，按 stream-json 的格式回话
function fakeGemini(lines: object[], exit = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'gavel-gemini-'));
  const bin = join(dir, 'gemini');
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require('fs');
fs.writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify({ args: process.argv.slice(2), stdin: fs.readFileSync(0, 'utf8') }));
for (const l of ${JSON.stringify(lines)}) console.log(JSON.stringify(l));
process.exit(${exit});
`);
  chmodSync(bin, 0o755);
  return { bin, dir, seen: () => JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')) };
}

test('gemini：只读用 default 档、动手用 yolo 档；选的模型、续接的会话都传过去；最终回复不含调工具之前的话', async () => {
  const saved = { fake: process.env.GAVEL_FAKE_AGENTS, cmd: commands.gemini };
  delete process.env.GAVEL_FAKE_AGENTS;
  try {
    registerApiModels([], [], { gemini: ['pro'] });
    const g = fakeGemini([
      { type: 'init', session_id: 's-1', model: 'pro' },
      { type: 'message', role: 'user', content: '…' },
      { type: 'message', role: 'assistant', content: '我先看看', delta: true },
      { type: 'tool_use', tool_name: 'read_file', tool_id: 't1', parameters: { file_path: 'a.md' } },
      { type: 'tool_result', tool_id: 't1', status: 'success' },
      { type: 'message', role: 'assistant', content: '{"ok":', delta: true },
      { type: 'message', role: 'assistant', content: 'true}', delta: true },
      { type: 'result', status: 'success', stats: {} },
    ]);
    commands.gemini = g.bin;
    const events: string[] = [];
    const r = await callAgent({ agent: 'gemini/pro', cwd: g.dir, access: 'read', system: '你是复核', prompt: '看一下', schema: { type: 'object' }, onEvent: (k, t) => events.push(`${k}｜${t}`) });
    assert.deepEqual(r, { text: '{"ok":true}', structured: { ok: true }, sessionId: 's-1', reportedModel: 'pro' });
    assert.deepEqual(events, ['text｜我先看看', 'tool｜read_file a.md']);
    assert.deepEqual(g.seen().args, ['-o', 'stream-json', '--skip-trust', '--approval-mode', 'default', '-m', 'pro']);
    assert.match(g.seen().stdin, /^你是复核\n\n---\n\n看一下\n\n最终回复只输出一个 JSON 对象/);

    await callAgent({ agent: 'gemini', cwd: g.dir, access: 'write', system: '你是主笔', prompt: '接着改', resume: 's-1' });
    assert.deepEqual(g.seen().args, ['-o', 'stream-json', '--skip-trust', '--approval-mode', 'yolo', '-r', 's-1']);
    assert.equal(g.seen().stdin, '接着改', '续接会话时不重复系统提示词');

    commands.gemini = fakeGemini([{ type: 'result', status: 'error', error: { message: 'quota exceeded' } }], 1).bin;
    await assert.rejects(callAgent({ agent: 'gemini', cwd: g.dir, access: 'none', prompt: 'x' }), /gemini 报错：quota exceeded/);
    commands.gemini = fakeGemini([], 41).bin;
    await assert.rejects(callAgent({ agent: 'gemini', cwd: g.dir, access: 'none', prompt: 'x' }), /还没有登录/);
  } finally {
    commands.gemini = saved.cmd;
    if (saved.fake) process.env.GAVEL_FAKE_AGENTS = saved.fake;
    registerApiModels();
  }
});

test('订阅额度：codex 向它的 app-server 查；claude 从调用输出里顺带记下', async () => {
  const { noteClaudeRateLimit, quotas, readCodexQuota } = await import('../../src/quota.ts');
  const dir = mkdtempSync(join(tmpdir(), 'gavel-codex-'));
  const bin = join(dir, 'codex');
  // 冒充 codex app-server：按 JSON-RPC 一问一答
  writeFileSync(bin, `#!/usr/bin/env node
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') console.log(JSON.stringify({ id: m.id, result: {} }));
  if (m.method === 'account/rateLimits/read') console.log(JSON.stringify({ id: m.id, result: { rateLimits: { planType: 'plus', rateLimitReachedType: null,
    primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: 4102444800 }, secondary: { usedPercent: 3.4, windowDurationMins: 10080, resetsAt: 4102444800 } } } }));
});
`);
  chmodSync(bin, 0o755);
  const saved = commands.codex;
  commands.codex = bin;
  try {
    const q = await readCodexQuota();
    assert.deepEqual({ ...q, at: 0 }, { cli: 'codex', plan: 'plus', limited: undefined, at: 0, windows: [{ minutes: 300, usedPercent: 7, resetsAt: 4102444800000 }, { minutes: 10080, usedPercent: 3, resetsAt: 4102444800000 }] });
  } finally { commands.codex = saved; }

  // 过了重置时间的窗口按 0 算
  noteClaudeRateLimit({ status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: 1 }, seven_day: { utilization: 0.17, resetsAt: 4102444800 } } });
  // 不去问真的 codex
  process.env.GAVEL_FAKE_AGENTS ??= 'none';
  const claude = (await quotas()).find((x) => x.cli === 'claude')!;
  assert.deepEqual(claude.windows, [{ minutes: 300, usedPercent: 0, resetsAt: undefined }, { minutes: 10080, usedPercent: 17, resetsAt: 4102444800000 }]);
});

test('claude 续接会话：报的花费是整个会话的累计，只把这一次的差额算进去', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gavel-claude-'));
  const bin = join(dir, 'claude');
  const reply = (total: number) => writeFileSync(bin, `#!/usr/bin/env node
require('fs').readFileSync(0);
console.log(JSON.stringify({ type: 'result', session_id: 'sess-1', result: '好', total_cost_usd: ${total} }));
`);
  const saved = { fake: process.env.GAVEL_FAKE_AGENTS, cmd: commands.claude };
  delete process.env.GAVEL_FAKE_AGENTS;
  commands.claude = bin;
  try {
    const call = (resume?: string) => callAgent({ agent: 'claude', cwd: dir, access: 'none', prompt: 'x', resume });
    reply(1.5); chmodSync(bin, 0o755);
    assert.equal((await call()).costUsd, 1.5);
    reply(4);
    assert.equal((await call('sess-1')).costUsd, 2.5);
    reply(9);
    assert.equal((await call('sess-1')).costUsd, 5);
  } finally {
    commands.claude = saved.cmd;
    if (saved.fake) process.env.GAVEL_FAKE_AGENTS = saved.fake;
  }
});

test('浏览器工具：claude 和 codex 调用时挂上 Gavel 的工具服务，只读步骤单独放行；没勾选就不挂', async () => {
  const { setBrowserHost } = await import('../../src/browser-tools.ts');
  const dir = mkdtempSync(join(tmpdir(), 'gavel-mcp-'));
  // 冒充命令行：记下收到的参数，回一句话
  const fake = (name: string, lines: string) => {
    const bin = join(dir, name);
    writeFileSync(bin, `#!/usr/bin/env node
const fs = require('fs'); fs.readFileSync(0);
fs.writeFileSync(${JSON.stringify(join(dir, `${name}.args.json`))}, JSON.stringify(process.argv.slice(2)));
${lines}
`);
    chmodSync(bin, 0o755);
    return bin;
  };
  const saved = { fake: process.env.GAVEL_FAKE_AGENTS, claude: commands.claude, codex: commands.codex };
  delete process.env.GAVEL_FAKE_AGENTS;
  commands.claude = fake('claude', `console.log(JSON.stringify({ type: 'result', session_id: 's', result: '好' }));`);
  commands.codex = fake('codex', `const o = process.argv[process.argv.indexOf('-o') + 1]; fs.writeFileSync(o, '好');`);
  const closed: string[] = [];
  const noop = async () => '';
  setBrowserHost({ open: noop, eval: noop, click: noop, type: noop, screenshot: noop, console: noop, close: async (s) => { closed.push(s); } }, { url: 'http://127.0.0.1:1', token: 'tok', server: '/x/gavel-browser-mcp.mjs' });
  const args = (name: string): string[] => JSON.parse(readFileSync(join(dir, `${name}.args.json`), 'utf8'));
  try {
    await callAgent({ agent: 'claude', cwd: dir, access: 'read', prompt: 'x', browser: 'run-verify-1' });
    const a = args('claude');
    const cfg = JSON.parse(a[a.indexOf('--mcp-config') + 1]);
    assert.deepEqual(cfg.mcpServers.gavel, { command: 'node', args: ['/x/gavel-browser-mcp.mjs'], env: { GAVEL_BRIDGE_URL: 'http://127.0.0.1:1', GAVEL_BRIDGE_TOKEN: 'tok', GAVEL_BRIDGE_SESSION: 'run-verify-1', GAVEL_BRIDGE_CWD: dir } });
    assert.ok(a.includes('--strict-mcp-config'));
    assert.equal(a[a.indexOf('--allowedTools') + 1], 'mcp__gavel__*');
    assert.deepEqual(closed, ['run-verify-1'], '调用结束后把它开的页面关掉');

    // 可写的步骤已经全部放行，不用再单独放行
    await callAgent({ agent: 'claude', cwd: dir, access: 'write', prompt: 'x', browser: 's2' });
    assert.ok(args('claude').includes('--mcp-config') && !args('claude').includes('--allowedTools'));
    // 没勾选：不挂
    await callAgent({ agent: 'claude', cwd: dir, access: 'read', prompt: 'x' });
    assert.ok(!args('claude').includes('--mcp-config'));

    await callAgent({ agent: 'codex', cwd: dir, access: 'read', prompt: 'x', browser: 's3' });
    const c = args('codex');
    for (const want of ['mcp_servers.gavel.command="node"', 'mcp_servers.gavel.args=["/x/gavel-browser-mcp.mjs"]', 'mcp_servers.gavel.default_tools_approval_mode="approve"', 'mcp_servers.gavel.required=true', 'mcp_servers.gavel.env.GAVEL_BRIDGE_SESSION="s3"', 'mcp_servers.gavel.env.GAVEL_BRIDGE_TOKEN="tok"']) assert.ok(c.includes(want), want);
    await callAgent({ agent: 'codex', cwd: dir, access: 'read', prompt: 'x' });
    assert.ok(!args('codex').some((x) => x.startsWith('mcp_servers')));
  } finally {
    commands.claude = saved.claude; commands.codex = saved.codex;
    if (saved.fake) process.env.GAVEL_FAKE_AGENTS = saved.fake;
    setBrowserHost(undefined);
  }
});
