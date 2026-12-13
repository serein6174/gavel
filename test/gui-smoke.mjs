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
await page.waitForSelector('[data-template]');
// 流程模板是从应用内置的目录读出来的：列表为空说明模板或提示词文件没被找到
const templates = (await page.locator('[data-template] b').allInnerTexts());
if (!templates.includes('默认五步') || !templates.includes('小改动')) throw new Error(`流程列表里缺少内置模板：${JSON.stringify(templates)}`);
// 侧栏底部的订阅额度（本机装了 codex 且已登录才会有）
await page.waitForSelector('[data-quota]', { timeout: 20000 }).catch(() => console.log('没有拿到订阅额度'));
await page.screenshot({ path: join(out, 'smoke-new.png') });
await page.click('text=⚙ 设置');
// 给订阅的命令行填上可选模型：选模型的地方多出「claude/opus」
await page.fill('input[aria-label="claude 可选模型"]', 'opus, sonnet');
await page.locator('button', { hasText: /^保存$/ }).click();
await page.click('text=＋ 新建运行');
await page.waitForSelector('select option[value="claude/opus"]', { state: 'attached' });
if (!(await page.locator('select option[value="codex"]').count())) throw new Error('选模型的地方没有 codex');
await page.click('text=⚙ 设置');
await page.waitForFunction(() => document.querySelector('input[aria-label="claude 可选模型"]')?.value === 'opus, sonnet').catch(() => { throw new Error('填的可选模型没有存下来'); });
await page.locator('button', { hasText: '检测命令' }).click();
await page.waitForSelector('text=版本：', { timeout: 30000 });
await page.screenshot({ path: join(out, 'smoke-settings.png') });
console.log(await page.locator('main').innerText());
await app.close();
console.log('smoke OK');
