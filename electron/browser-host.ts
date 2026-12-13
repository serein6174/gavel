// 桌面版提供给模型的浏览器：每个会话一个隐藏窗口，隔离方式和页面检查一样
// （独立的不落盘会话、只能读页面所在目录的本地文件、不能联网、弹框下载新窗口一律拒绝）。
// 另外起一个只听本机的转接服务，订阅命令行的工具服务经它把调用转进来。
import { BrowserWindow, session as electronSession } from 'electron';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BROWSER_TOOLS, runBrowserTool, setBrowserHost, type BrowserHost } from '../src/browser-tools.ts';

interface Page { win: BrowserWindow; errors: string[]; root: string; idle: NodeJS.Timeout }
const pages = new Map<string, Page>();
const IDLE = 10 * 60_000;

function page(id: string): Page {
  const p = pages.get(id);
  if (!p || p.win.isDestroyed()) throw new Error('还没有打开页面，先用 browser_open');
  clearTimeout(p.idle);
  // 模型忘了关、或者中途出错：闲置一阵自己关掉
  p.idle = setTimeout(() => void host.close(id), IDLE);
  return p;
}
const run = <T>(p: Page, js: string): Promise<T> => Promise.race([p.win.webContents.executeJavaScript(js, true), new Promise<never>((_r, reject) => setTimeout(() => reject(new Error('执行超时（15 秒）')), 15_000))]);

const host: BrowserHost = {
  async open(id, file, width, height) {
    await host.close(id);
    const ses = electronSession.fromPartition(`gavel-browser-${id}-${Date.now()}`, { cache: false });
    const root = pathToFileURL(dirname(file)).href;
    ses.webRequest.onBeforeRequest((d, done) => done({ cancel: !(d.url.startsWith(root) || d.url.startsWith('data:') || d.url.startsWith('blob:') || d.url.startsWith('devtools:')) }));
    ses.setPermissionRequestHandler((_wc, _perm, done) => done(false));
    ses.on('will-download', (e) => e.preventDefault());
    const win = new BrowserWindow({ show: false, width, height, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    const p: Page = { win, errors: [], root, idle: setTimeout(() => void host.close(id), IDLE) };
    pages.set(id, p);
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e, url) => { if (!url.startsWith(root)) e.preventDefault(); });
    wc.on('console-message', (_e, level, message) => { if (level >= 3 && !/Electron Security Warning/.test(message)) p.errors.push(message); });
    wc.on('did-fail-load', (_e, _code, desc, url, isMain) => { if (!isMain) p.errors.push(`加载失败：${url}（${desc}）`); });
    win.setContentSize(width, height);
    await Promise.race([wc.loadFile(file), new Promise((_r, reject) => setTimeout(() => reject(new Error('页面加载超时')), 20_000))]);
    // alert / confirm / prompt 会卡住页面：换成直接返回
    await run(p, 'window.alert = window.confirm = () => true; window.prompt = () => ""; new Promise((r) => setTimeout(r, 300))');
    return `已打开，窗口 ${width}×${height}。标题：${wc.getTitle() || '（无）'}。${p.errors.length ? `加载时控制台报错 ${p.errors.length} 条：\n${p.errors.slice(0, 10).join('\n')}` : '加载时控制台没有报错。'}`;
  },
  async eval(id, js) {
    const p = page(id);
    // 先当表达式执行，语法上不是表达式再当语句执行
    const wrapped = `(async () => { const __s = ${JSON.stringify(js)}; let __f; try { __f = new Function('return (async () => (' + __s + '\\n))()'); } catch { __f = new Function('return (async () => {' + __s + '\\n})()'); } const __v = await __f(); try { return JSON.stringify(__v === undefined ? null : __v) ?? String(__v); } catch { return String(__v); } })()`;
    return run<string>(p, wrapped);
  },
  async click(id, selector) {
    return run<string>(page(id), `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return '出错：没有找到 ' + ${JSON.stringify(selector)}; el.scrollIntoView({ block: 'center' }); el.click(); return '已点击 ' + el.tagName.toLowerCase() + (el.textContent ? '「' + el.textContent.trim().slice(0, 30) + '」' : ''); })()`);
  },
  async type(id, selector, text) {
    return run<string>(page(id), `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return '出错：没有找到 ' + ${JSON.stringify(selector)}; el.focus(); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return '已填入'; })()`);
  },
  async screenshot(id, file) {
    await writeFile(file, (await page(id).win.webContents.capturePage()).toPNG());
    return `已截图，存到 ${file}`;
  },
  async console(id) {
    const p = page(id);
    return p.errors.length ? `控制台报错 ${p.errors.length} 条：\n${[...new Set(p.errors)].slice(0, 30).join('\n')}` : '控制台没有报错。';
  },
  async close(id) {
    const p = pages.get(id);
    if (!p) return;
    pages.delete(id);
    clearTimeout(p.idle);
    if (!p.win.isDestroyed()) p.win.destroy();
  },
};

// 起转接服务并登记。只听本机，随机端口，每次启动换一个口令
export async function startBrowserHost(): Promise<void> {
  const token = randomBytes(24).toString('hex');
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 2_000_000) req.destroy(); });
    req.on('end', async () => {
      const reply = (code: number, o: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.headers.authorization !== `Bearer ${token}`) return reply(401, {});
      try {
        if (req.url === '/tools') return reply(200, { tools: BROWSER_TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: { type: 'object', properties: t.properties, required: t.required }, annotations: { readOnlyHint: t.readOnly } })) });
        const m = JSON.parse(body || '{}');
        if (req.url === '/call' && typeof m.session === 'string' && typeof m.cwd === 'string') return reply(200, { text: await runBrowserTool(m.session, m.cwd, String(m.name), m.args) });
        reply(404, {});
      } catch (e: any) { reply(400, { error: String(e?.message ?? e) }); }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  // 装好的应用里，这个脚本在 app.asar.unpacked 下面：命令行是在应用外面启动它的，读不了 asar 包
  const script = join(import.meta.dirname, '../../bin/gavel-browser-mcp.mjs').replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
  const info = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token, server: script, node: { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } } };
  setBrowserHost(host, info);
  // 自动化测试要从外面连进来：指定了文件就把地址和口令写进去（只有测试会设这个变量）
  if (process.env.GAVEL_BRIDGE_INFO) await writeFile(process.env.GAVEL_BRIDGE_INFO, JSON.stringify(info), { mode: 0o600 });
}
