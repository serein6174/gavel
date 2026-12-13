// 装好的应用冒烟测试（隐藏窗口，不调模型）：能启动、内置模板和提示词找得到、设置页能打开，
// 以及真实环境验收的工具服务在应用外面也能跑起来（用应用自己当 node，不依赖系统里装的 Node）。
// GAVEL_HOME=<空目录> node test/pack-smoke.mjs <应用的可执行文件> <截图目录>
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright-core';

const [exe, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const infoFile = join(out, 'bridge.json');
const port = 9444;
const app = spawn(exe, [`--remote-debugging-port=${port}`], { env: { ...process.env, GAVEL_HIDDEN: '1', GAVEL_BRIDGE_INFO: infoFile }, stdio: 'ignore' });
let browser;
for (let i = 0; i < 60 && !browser; i++) { await new Promise((r) => setTimeout(r, 500)); browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined); }
if (!browser) { app.kill(); throw new Error('装好的应用没有起来'); }
let mcp;
try {
  const page = browser.contexts()[0].pages()[0] ?? await browser.contexts()[0].waitForEvent('page');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForSelector('text=新建运行', { timeout: 20000 });
  await page.click('text=＋ 新建运行');
  await page.waitForSelector('[data-template]');
  const templates = await page.locator('[data-template] b').allInnerTexts();
  if (templates.length !== 5) throw new Error(`内置模板应该有 5 个，实际：${JSON.stringify(templates)}`);
  // 提示词是在启动时从包里读出来的：模板页能画出流程图说明都读到了
  await page.click('text=▤ 流程模板');
  await page.waitForSelector('[data-stage]');
  await page.click('text=⚙ 设置');
  await page.waitForSelector('text=订阅（命令行）');
  await page.screenshot({ path: join(out, 'pack-settings.png') });

  // 工具服务：按命令行的方式，用应用自己当 node 启动它
  const info = JSON.parse(readFileSync(infoFile, 'utf8'));
  if (info.server.includes(`app.asar${'/'}`)) throw new Error(`工具服务脚本还在 asar 包里：${info.server}`);
  const site = join(out, 'site');
  mkdirSync(site, { recursive: true });
  writeFileSync(join(site, 'index.html'), '<title>ok</title><button onclick="document.title=\'clicked\'">按钮</button>');
  mcp = spawn(info.node.command, [info.server], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...info.node.env, GAVEL_BRIDGE_URL: info.url, GAVEL_BRIDGE_TOKEN: info.token, GAVEL_BRIDGE_SESSION: 'p1', GAVEL_BRIDGE_CWD: site } });
  const waiting = new Map();
  createInterface({ input: mcp.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
  let id = 0;
  const rpc = (method, params) => new Promise((resolve, reject) => { const i = ++id; waiting.set(i, resolve); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); setTimeout(() => reject(new Error(`${method} 没有回应`)), 20000); });
  const tool = async (name, args = {}) => (await rpc('tools/call', { name, arguments: args })).result.content[0].text;
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  if ((await rpc('tools/list')).result.tools.length !== 6) throw new Error('工具清单不对');
  if (!/已打开.*标题：ok/.test(await tool('browser_open', { path: 'index.html' }))) throw new Error('打不开页面');
  await tool('browser_click', { selector: 'button' });
  const title = await tool('browser_eval', { script: 'document.title' });
  if (title !== '"clicked"') throw new Error(`点击没有生效：${title}`);
  console.log('pack-smoke OK', JSON.stringify(templates));
} finally {
  mcp?.kill();
  await browser.contexts()[0].pages()[0]?.evaluate(() => window.close()).catch(() => {});
  await new Promise((r) => setTimeout(r, 1500));
  app.kill();
  await browser.close().catch(() => {});
}
