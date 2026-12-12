// 桌面版端到端（隐藏窗口，会真实调用模型，约 10 分钟）：
// GAVEL_HOME=<临时目录> node test/gui-e2e.mjs <截图目录> <测试仓库> <需求>
import { _electron as electron } from 'playwright-core';
import { join } from 'node:path';

const [out, repo, request] = process.argv.slice(2);
const LONG = { timeout: 15 * 60 * 1000 };
const app = await electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1' } });
const page = await app.firstWindow();
page.on('pageerror', (e) => console.log('page error:', e.message));
let n = 0;
const shot = async (name) => { await page.waitForTimeout(600); await page.screenshot({ path: join(out, `${String(++n).padStart(2, '0')}-${name}.png`) }); console.log('shot', name); };
const card = async (title, name) => { await page.waitForSelector(`h2:has-text("${title}")`, LONG); await shot(name); };
const click = (text) => page.locator('button', { hasText: text }).first().click();

await page.click('text=＋ 新建运行');
await page.fill('input[placeholder^="/Users"]', repo);
await page.fill('textarea', request);
await shot('new');
await click('开始');
await page.waitForSelector('button:has-text("定方向"):not([disabled])', LONG);
await shot('chat');
await click('定方向');
await card('拍板：方向简报', 'brief');
await click('通过，进入规划');
await page.waitForSelector('text=▶', LONG);
await page.waitForTimeout(20000);
await shot('planning');
await card('拍板：两份方案', 'plans');
await click('都送去评审');
await card('拍板：定稿方案', 'review');
await click('通过定稿');
await card('拍板：主笔产出', 'exec');
await click('交给复核');
await card('拍板：复核结论', 'verify');
await page.locator('button', { hasText: /接受/ }).first().click();
await card('合并到仓库', 'merge');
await click('先不合并');
await page.waitForSelector('header >> text=已完成', LONG);
await shot('done');
await app.close();
console.log('E2E OK');
