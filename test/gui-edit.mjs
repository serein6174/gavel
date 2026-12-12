// 编辑器（不调用模型：运行停在简报已生成的创意阶段）：GAVEL_HOME=<目录> node test/gui-edit.mjs <截图目录>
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
  await page.waitForSelector('h2:has-text("拍板：方向简报")'); step('brief card');
  await page.screenshot({ path: join(out, 'c5-brief.png') });
  await click('直接编辑简报'); step('click edit');
  await page.waitForSelector('.cm-content'); step('editor');
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(out, 'c6-editor.png') });
  await click('放弃修改'); step('discard');
  await page.waitForSelector('h2:has-text("拍板：方向简报")'); step('back to card');
  console.log('edit OK');
} finally {
  await app.close();
}
