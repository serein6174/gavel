// 用已完成的运行检查各阶段视图（隐藏窗口，不调用模型）。先用 node test/make-fixtures.ts <数据目录> 造数据：
// GAVEL_HOME=<数据目录>/done node test/gui-history.mjs <截图目录>
import { _electron as electron } from 'playwright-core';
import { join } from 'node:path';

const out = process.argv[2] ?? '.';
const app = await electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1' } });
const page = await app.firstWindow();
page.on('pageerror', (e) => console.log('page error:', e.message));
page.on('console', (m) => m.type() === 'error' && console.log('console error:', m.text()));
await page.waitForSelector('aside button:has-text("demo")');
await page.locator('aside button', { hasText: 'demo' }).first().click();
// 流水线上的阶段名来自模板：默认五步加上最后的合并
const header = await page.locator('main').innerText();
for (const name of ['01 创意', '02 规划', '03 评审', '04 主笔', '05 复核', '06 合并']) {
  if (!header.replace(/\s+/g, ' ').includes(name)) throw new Error(`流水线上没有「${name}」`);
}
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
