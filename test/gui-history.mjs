// 用已完成的运行检查各阶段视图（隐藏窗口，不调用模型）：GAVEL_HOME=<目录> node test/gui-history.mjs <截图目录>
import { _electron as electron } from 'playwright-core';
import { join } from 'node:path';

const out = process.argv[2] ?? '.';
const app = await electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1' } });
const page = await app.firstWindow();
page.on('pageerror', (e) => console.log('page error:', e.message));
page.on('console', (m) => m.type() === 'error' && console.log('console error:', m.text()));
await page.waitForSelector('aside button:has-text("demo")');
await page.locator('aside button', { hasText: 'demo' }).first().click();
const stages = ['创意', '规划', '评审', '主笔', '复核'];
for (const [i, st] of stages.entries()) {
  await page.locator(`div[title="查看这一步的产出"]`, { hasText: st }).click();
  await page.waitForSelector('text=历史产出');
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(out, `h${i + 1}-${st}.png`) });
  // 有标签页的，第二个标签也截一张
  const tabs = page.locator('section .border-b-2');
  if (await tabs.count() > 1) {
    await tabs.nth(1).click();
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(out, `h${i + 1}-${st}-2.png`) });
  }
}
await app.close();
console.log('history OK');
