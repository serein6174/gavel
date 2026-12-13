// 在界面里选「小改动」模板，从新建一路点到完成（隐藏窗口，用假模型，不调真实模型）：
// GAVEL_HOME=<空目录> GAVEL_FAKE_AGENTS=<假模型脚本> node test/gui-quick.mjs <截图目录> <测试仓库>
// 假模型脚本可以直接用 node test/make-fixtures.ts 生成的 <数据目录>/done/fake.json（复核第一次不通过、第二次通过）。
import { _electron as electron } from 'playwright-core';
import { join } from 'node:path';

const [out, repo] = process.argv.slice(2);
const app = await electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1' } });
const page = await app.firstWindow();
page.setDefaultTimeout(20000);
page.on('pageerror', (e) => console.log('page error:', e.message));
const click = (t) => page.locator('button', { hasText: t }).first().click();
const card = (title) => page.waitForSelector(`h2:has-text("${title}")`);
try {
  await page.click('text=＋ 新建运行');
  await page.fill('input[placeholder^="/Users"]', repo);
  await page.fill('textarea', '把问候语改成你好');
  await page.click('[data-template="quick"]');
  // 小改动只有主笔和复核两个角色，模型直接在流程图上选；主笔下面还有一个「换人修复」，默认不换人
  await page.waitForFunction(() => document.querySelectorAll('[data-role-select]').length === 3);
  if ((await page.inputValue('select[data-role-select="fixer"]')) !== '') throw new Error('换人修复默认应该是不换人');
  await page.screenshot({ path: join(out, 'q1-new.png') });
  await click('开始');
  await card('待确认：主笔产出');
  await page.screenshot({ path: join(out, 'q2-exec.png') });
  // 代码改动在右边的侧栏里看，线程和底下的输入框都还在，可以顺便问一句
  await page.waitForSelector('[data-pane]');
  // 拖侧栏左边那条线可以调宽度
  const before = (await page.locator('[data-pane]').boundingBox()).width;
  const handle = await page.locator('[data-pane-handle]').boundingBox();
  await page.mouse.move(handle.x + 3, handle.y + 200);
  await page.mouse.down();
  await page.mouse.move(handle.x + 3 + 140, handle.y + 200, { steps: 5 });
  await page.mouse.up();
  const after = (await page.locator('[data-pane]').boundingBox()).width;
  if (Math.abs(before - after - 140) > 6) throw new Error(`侧栏应该窄了 140 像素左右，实际从 ${before} 变成 ${after}`);
  await page.waitForSelector('button:has-text("在侧栏查看") svg');
  await page.fill('textarea[aria-label="提问"]', '现在在做什么？');
  await page.keyboard.press('Enter');
  await page.waitForSelector('text=主笔正在按需求改代码');
  await page.screenshot({ path: join(out, 'q2-btw.png') });
  await click('交给复核');
  // 假模型的复核第一次不通过：退回一轮，再接受
  await card('待确认：复核结论');
  await click('退回主笔修复');
  await click('提交');
  await card('待确认：主笔产出');
  await click('交给复核');
  await card('待确认：复核结论');
  await page.screenshot({ path: join(out, 'q3-verify.png') });
  await page.locator('button', { hasText: /^接受$/ }).first().click();
  await card('合并到仓库');
  await click('暂不合并');
  await page.waitForSelector('text=已完成。改动在分支');
  await page.screenshot({ path: join(out, 'q4-done.png') });
  console.log('quick OK');
} finally {
  await app.close();
}
