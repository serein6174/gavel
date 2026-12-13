// 正常方式启动一个隐藏的应用实例，再经调试端口接上它。
// 不用 Playwright 自己的启动方式：那样系统钥匙串被换成假的，界面里保存的服务商密钥解不开。
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

export async function launch(port = 9333) {
  const root = new URL('../..', import.meta.url).pathname;
  const child = spawn(`${root}node_modules/.bin/electron`, ['.', `--remote-debugging-port=${port}`], { cwd: root, env: { ...process.env, GAVEL_HIDDEN: '1' }, stdio: 'ignore' });
  let browser;
  for (let i = 0; i < 60 && !browser; i++) {
    await new Promise((r) => setTimeout(r, 500));
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined);
  }
  if (!browser) { child.kill(); throw new Error('应用没有起来'); }
  const page = browser.contexts()[0].pages()[0] ?? await browser.contexts()[0].waitForEvent('page');
  // 窗口是隐藏的，画面大小靠这个定：1440×900，按 2 倍像素出图
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  // 正常退出：让应用自己关窗口收尾
  const close = async () => { await page.evaluate(() => window.close()).catch(() => {}); await new Promise((r) => setTimeout(r, 1500)); child.kill(); await browser.close().catch(() => {}); };
  return { page, close };
}
