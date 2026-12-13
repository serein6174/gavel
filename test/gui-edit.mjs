// 编辑器（不调用模型：运行停在方向简报的决策卡上）。先用 node test/make-fixtures.ts <数据目录> 造数据：
// GAVEL_HOME=<数据目录>/brief GAVEL_FAKE_AGENTS=<数据目录>/brief/fake.json node test/gui-edit.mjs <截图目录>
import { _electron as electron } from 'playwright-core';
import { join } from 'node:path';

const out = process.argv[2] ?? '.';
const step = (s) => console.log('step', s);
const app = await electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1' } });
const page = await app.firstWindow();
page.setDefaultTimeout(20000);
page.on('pageerror', (e) => console.log('page error:', e.message));
const click = (t) => page.locator('button', { hasText: t }).first().click();
try {
  await page.locator('aside button', { hasText: 'demo' }).first().click();
  await click('继续'); step('resume');
  await page.waitForSelector('h2:has-text("待确认：方向简报")'); step('brief card');
  await page.screenshot({ path: join(out, 'c5-brief.png') });
  await click('编辑简报'); step('click edit');
  await page.waitForSelector('.cm-content'); step('editor');
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(out, 'c6-editor.png') });
  await click('放弃修改'); step('discard');
  // 编辑时卡片最大化了整个区域，线程里那一张是藏起来的，所以只认看得见的那张
  await page.waitForSelector('h2:has-text("待确认：方向简报"):visible'); step('back to card');
  console.log('edit OK');
} finally {
  await app.close();
}
