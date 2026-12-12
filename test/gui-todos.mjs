// 待办页（隐藏窗口，用假模型）：记一条、用「小改动」跑起来、回到待办页看到进展。
// GAVEL_HOME=<空目录> GAVEL_FAKE_AGENTS=<假模型脚本> node test/gui-todos.mjs <截图目录> <测试仓库>
import { _electron as electron } from 'playwright-core';
import { join } from 'node:path';

const [out, repo] = process.argv.slice(2);
const app = await electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1' } });
const page = await app.firstWindow();
page.setDefaultTimeout(20000);
page.on('pageerror', (e) => console.log('page error:', e.message));
const click = (t) => page.locator('button', { hasText: t }).first().click();
try {
  await click('待办');
  await page.fill('textarea[aria-label="待办内容"]', '把问候语改成你好');
  await page.fill('input[aria-label="仓库"]', repo);
  await click('记下');
  await page.waitForSelector('text=还没跑（1）');
  await page.screenshot({ path: join(out, 'd1-added.png') });

  // 默认用「小改动」跑，跑起来就跳到那次运行
  await click('跑这条');
  await page.waitForSelector('h2:has-text("拍板：主笔产出")');
  await click('待办');
  await page.waitForSelector('text=等你拍板（1）');
  await page.waitForSelector('button:has-text("去拍板")');
  await page.screenshot({ path: join(out, 'd2-waiting.png') });
  console.log('todos OK');
} finally {
  await app.close();
}
