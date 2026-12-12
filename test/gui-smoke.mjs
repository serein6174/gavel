// 桌面版冒烟测试（隐藏窗口）：node test/gui-smoke.mjs <截图目录>
import { _electron as electron } from 'playwright-core';
import { join } from 'node:path';

const out = process.argv[2] ?? '.';
const app = await electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1' } });
const page = await app.firstWindow();
page.on('console', (m) => m.type() === 'error' && console.log('console error:', m.text()));
page.on('pageerror', (e) => console.log('page error:', e.message));
await page.waitForSelector('text=新建运行');
await page.click('text=＋ 新建运行');
await page.waitForSelector('select[aria-label="流程"] option', { state: 'attached' });
// 流程模板是从应用自带的目录读出来的：列表为空说明模板或提示词文件没被找到
const templates = await page.locator('select[aria-label="流程"] option').allInnerTexts();
if (!templates.includes('默认五步') || !templates.includes('小改动')) throw new Error(`流程下拉里缺少内置模板：${JSON.stringify(templates)}`);
await page.screenshot({ path: join(out, 'smoke-new.png') });
await page.click('text=⚙ 设置');
await page.click('text=检测命令');
await page.waitForSelector('text=版本：', { timeout: 30000 });
await page.screenshot({ path: join(out, 'smoke-settings.png') });
console.log(await page.locator('main').innerText());
await app.close();
console.log('smoke OK');
