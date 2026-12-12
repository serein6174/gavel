// 待办页（隐藏窗口，用假模型）：记三条，改选项后在后台一次跑两条，第三条被同仓库上限拦住。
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

  // 再记两条，换成带参数的流程，展开选项改测试命令，然后一次在后台跑两条
  for (const text of ['第二条', '第三条']) {
    await page.fill('textarea[aria-label="待办内容"]', text);
    await click('记下');
    await page.waitForSelector(`[data-todo] >> text=${text}`);
  }
  await page.waitForSelector('text=还没跑（3）');
  const second = page.locator('[data-todo]', { hasText: '第二条' });
  await second.locator('select[aria-label="用哪个流程"]').selectOption({ label: '写到测试通过' });
  await second.locator('button', { hasText: '选项' }).click();
  await second.locator('input[aria-label="测试命令"]').fill('true');
  await second.locator('input[aria-label="花费上限"]').fill('2');
  await page.screenshot({ path: join(out, 'd0-options.png') });
  await second.locator('input[aria-label="选中这条"]').check();
  await page.locator('[data-todo]', { hasText: '第三条' }).locator('input[aria-label="选中这条"]').check();
  await click('在后台跑选中的 2 条');
  // 没有跳走，仍在待办页；两条都跑了起来
  await page.waitForSelector('text=已经开始 2 条');
  await page.waitForSelector('text=还没跑（1）');
  // 第二条用的是「写到测试通过」：主笔自动通过，跑命令前停下来问，命令是改过的那条
  await page.waitForSelector('text=等你拍板（2）');
  await page.locator('[data-todo]', { hasText: '第二条' }).locator('button', { hasText: '去拍板' }).click();
  await page.waitForSelector('h2:has-text("允许「跑测试」执行这条命令吗？")');
  await page.waitForSelector('text=上限 $2.00');
  await click('待办');

  // 同一个仓库已经有两个在进行：第三条不让跑，并说明原因
  await click('跑这条');
  await page.waitForSelector('text=这个仓库已经有 2 个运行在进行');
  await page.waitForSelector('text=还没跑（1）');
  await page.screenshot({ path: join(out, 'd2-limit.png') });
  console.log('todos OK');
} finally {
  await app.close();
}
