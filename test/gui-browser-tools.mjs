// 浏览器工具从头到尾走一遍（隐藏窗口，不调模型）：起桌面版 → 起给命令行用的工具服务 → 像命令行那样发工具调用，
// 在一个真实页面上打开、填表、点击、读结果、看报错、截图。
// GAVEL_HOME=<空目录> node test/gui-browser-tools.mjs <放页面的目录>
import { _electron as electron } from 'playwright-core';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const dir = process.argv[2];
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'index.html'), `<!doctype html><meta charset="utf-8"><title>待办</title>
<form><input id="t" placeholder="要做什么"><button>添加</button></form><ul id="list"></ul>
<script>document.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); const li = document.createElement('li'); li.textContent = t.value; list.append(li); t.value = ''; });
fetch('https://evil.example/x').catch(() => {}); console.error('故意的报错');</script>`);
const infoFile = join(dir, 'bridge.json');
const app = await electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1', GAVEL_BRIDGE_INFO: infoFile } });
await (await app.firstWindow()).waitForSelector('text=新建运行');
let mcp;
try {
  const info = JSON.parse(readFileSync(infoFile, 'utf8'));
  mcp = spawn('node', [info.server], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, GAVEL_BRIDGE_URL: info.url, GAVEL_BRIDGE_TOKEN: info.token, GAVEL_BRIDGE_SESSION: 't1', GAVEL_BRIDGE_CWD: dir } });
  const waiting = new Map();
  createInterface({ input: mcp.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
  let id = 0;
  const rpc = (method, params) => new Promise((resolve, reject) => { const i = ++id; waiting.set(i, resolve); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); setTimeout(() => reject(new Error(`${method} 没有回应`)), 30000); });
  const tool = async (name, args = {}) => (await rpc('tools/call', { name, arguments: args })).result.content[0].text;
  const expect = (text, re) => { if (!re.test(text)) throw new Error(`期望 ${re}，实际：${text}`); };

  expect((await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } })).result.serverInfo.name, /^gavel$/);
  const tools = (await rpc('tools/list')).result.tools;
  if (tools.length !== 6 || !tools.find((t) => t.name === 'browser_open').annotations.readOnlyHint) throw new Error('工具清单不对');
  expect(await tool('browser_eval', { script: '1' }), /还没有打开页面/);
  expect(await tool('browser_open', { path: '../../etc/hosts' }), /出错：(找不到|只能访问工作目录里面的内容)/);
  expect(await tool('browser_open', { path: 'index.html', width: 375 }), /已打开，窗口 375×860。标题：待办。加载时控制台报错 \d+ 条/);
  expect(await tool('browser_type', { selector: '#t', text: '买牛奶' }), /已填入/);
  expect(await tool('browser_click', { selector: 'button' }), /已点击 button「添加」/);
  expect(await tool('browser_eval', { script: '[...document.querySelectorAll("#list li")].map((x) => x.textContent)' }), /^\["买牛奶"\]$/);
  expect(await tool('browser_eval', { script: 'const n = document.querySelectorAll("li").length; return n * 2;' }), /^2$/);
  expect(await tool('browser_click', { selector: '#nope' }), /出错：没有找到 #nope/);
  expect(await tool('browser_console'), /故意的报错/);
  expect(await tool('browser_screenshot', { path: 'shot.png' }), /已截图/);
  if (!existsSync(join(dir, 'shot.png'))) throw new Error('截图文件没有生成');
  expect(await tool('browser_screenshot', { path: '/tmp/outside.png' }), /只能访问工作目录里面的内容/);
  console.log('browser-tools OK');
} finally {
  mcp?.kill();
  await app.close();
}
