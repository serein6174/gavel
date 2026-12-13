// 桌面版提供的页面检查：用自己内置的浏览器内核开一个隐藏窗口。
// 打开的是模型刚写出来的页面，等于在用户机器上跑不可信的网页，所以关在一个单独的会话里：
// 读不到别处的登录状态，只能读本地文件、不能联网，弹框、下载、新窗口一律拒绝，超时强制关掉。
import { BrowserWindow, session } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PageChecker } from '../src/page-check.ts';

const TIMEOUT = 20_000;

export const checkPageInWindow: PageChecker = async (file, outDir, sizes) => {
  await mkdir(outDir, { recursive: true });
  // 不落盘的独立会话，每次检查一个
  const ses = session.fromPartition(`gavel-page-check-${Date.now()}`, { cache: false });
  const root = pathToFileURL(dirname(file)).href;
  // 只放行页面所在目录里的本地文件
  ses.webRequest.onBeforeRequest((d, done) => done({ cancel: !(d.url.startsWith(root) || d.url.startsWith('data:') || d.url.startsWith('blob:') || d.url.startsWith('devtools:')) }));
  ses.setPermissionRequestHandler((_wc, _perm, done) => done(false));
  ses.on('will-download', (e) => e.preventDefault());

  const errors: string[] = [];
  const views: Awaited<ReturnType<PageChecker>>['views'] = [];
  const win = new BrowserWindow({ show: false, width: sizes[0].width, height: sizes[0].height, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true } });
  const timer = setTimeout(() => { if (!win.isDestroyed()) win.destroy(); }, TIMEOUT * (sizes.length + 1));
  try {
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e, url) => { if (!url.startsWith(root)) e.preventDefault(); });
    wc.on('console-message', (_e, level, message) => { if (level >= 3 && !/Electron Security Warning/.test(message)) errors.push(message); });
    wc.on('did-fail-load', (_e, _code, desc, url, isMain) => { if (!isMain) errors.push(`加载失败：${url}（${desc}）`); });
    for (const size of sizes) {
      win.setContentSize(size.width, size.height);
      await Promise.race([wc.loadFile(file), new Promise((_r, reject) => setTimeout(() => reject(new Error('页面加载超时')), TIMEOUT))]);
      // 等页面自己的脚本跑完、布局稳定；alert / confirm / prompt 换成空操作，免得卡住
      await wc.executeJavaScript('window.alert = window.confirm = window.prompt = () => true; new Promise((r) => setTimeout(r, 500))', true);
      const { scrollWidth, clientWidth } = await wc.executeJavaScript('({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth })', true);
      const shot = join(outDir, `page-${size.width}.png`);
      await writeFile(shot, (await wc.capturePage()).toPNG());
      views.push({ ...size, file: shot, overflow: scrollWidth > clientWidth + 1, scrollWidth });
    }
  } finally {
    clearTimeout(timer);
    if (!win.isDestroyed()) win.destroy();
  }
  // 同一条报错两个尺寸各出一次，只留一条
  return { errors: [...new Set(errors)], views };
};
