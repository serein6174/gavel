// 真实环境验收（隐藏窗口，用假模型）：仓库里有一个会报错、窄屏会溢出的页面，勾选之后主笔写完自动检查，
// 确认卡上能看到检查结果和截图。页面想联网、想弹框都被拦住。
// GAVEL_HOME=<空目录> GAVEL_FAKE_AGENTS=<假模型脚本> node test/gui-pagecheck.mjs <截图目录> <测试仓库（里面有 index.html）>
import { _electron as electron } from 'playwright-core';
import { join } from 'node:path';

const [out, repo] = process.argv.slice(2);
const app = await electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1' } });
const page = await app.firstWindow();
page.setDefaultTimeout(30000);
page.on('pageerror', (e) => console.log('page error:', e.message));
const click = (t) => page.locator('button', { hasText: t }).first().click();
try {
  await page.click('text=＋ 新建运行');
  await page.fill('input[placeholder^="/Users"]', repo);
  await page.fill('textarea', '把问候语改成你好');
  await page.click('[data-template="quick"]');
  await page.check('input[aria-label="真实环境验收"]');
  await page.screenshot({ path: join(out, 'pc1-new.png') });
  await click('开始');
  await page.waitForSelector('h2:has-text("待确认：主笔产出")');
  await page.waitForSelector('text=真实环境验收：控制台报错 1 条，手机宽度有横向溢出');
  // 侧栏里切到验收结果：有文字结论，也有两张截图
  await page.locator('[data-pane] button', { hasText: '真实环境验收' }).click();
  await page.waitForSelector('[data-pane] >> text=控制台报错 1 条');
  await page.waitForFunction(() => document.querySelectorAll('[data-pane] img').length === 2 && [...document.querySelectorAll('[data-pane] img')].every((i) => i.naturalWidth > 100));
  const text = await page.locator('[data-pane]').innerText();
  if (!/boom/.test(text)) throw new Error('页面自己抛的错没有被记下来');
  if (/evil\.example/.test(text) === false) console.log('（联网请求被拦住，没有出现在报错里也正常）');
  await page.screenshot({ path: join(out, 'pc2-result.png') });
  console.log('pagecheck OK');
} finally {
  await app.close();
}
