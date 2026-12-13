// 决策卡交互（不调用模型：运行停在复核的决策卡上，只点开再取消）。先用 node test/make-fixtures.ts <数据目录> 造数据：
// GAVEL_HOME=<数据目录>/verify GAVEL_FAKE_AGENTS=<数据目录>/verify/fake.json node test/gui-cards.mjs <截图目录>
import { _electron as electron } from 'playwright-core';
import { join } from 'node:path';

const out = process.argv[2] ?? '.';
const app = await electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1' } });
const page = await app.firstWindow();
page.on('pageerror', (e) => console.log('page error:', e.message));
page.on('dialog', (d) => d.accept());
const click = (t) => page.locator('button', { hasText: t }).first().click();
await page.locator('aside button', { hasText: 'demo' }).first().click();
await click('继续');
await page.waitForSelector('h2:has-text("待确认：复核结论")');
await click('退回主笔修复');
await page.waitForSelector('input[type=checkbox]');
await page.waitForTimeout(500);
await page.screenshot({ path: join(out, 'c1-issues.png') });
await click('取消');
await click('回退到之前的步骤');
await page.waitForSelector('text=从该步骤重新运行');
await page.screenshot({ path: join(out, 'c2-back.png') });
// 回到创意：简报已有结果，不会调用模型
await click('回到 创意，从该步骤重新运行');
// 回到创意会接着之前的对话，等的是对话输入
await page.waitForSelector('button:has-text("定方向"):not([disabled])', { timeout: 30000 });
await page.screenshot({ path: join(out, 'c3-after-back.png') });
console.log(await page.locator('header').innerText());
await app.close();
console.log('cards OK');
