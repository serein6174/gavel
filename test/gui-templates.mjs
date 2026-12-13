// 流程模板页（隐藏窗口，不调模型）：看流程图、复制内置模板、有问题的模板指出第几行。
// GAVEL_HOME=<空目录> node test/gui-templates.mjs <截图目录>
import { _electron as electron } from 'playwright-core';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? '.';
const root = new URL('..', import.meta.url).pathname;
// 预先放一份写错的模板：角色没定义
const bad = join(process.env.GAVEL_HOME, 'templates/broken');
mkdirSync(bad, { recursive: true });
writeFileSync(join(bad, 'template.yaml'), readFileSync(join(root, 'templates/quick/template.yaml'), 'utf8').replace('role: reviewer', 'role: nobody'));

const app = await electron.launch({ args: ['.'], cwd: root, env: { ...process.env, GAVEL_HIDDEN: '1' } });
const page = await app.firstWindow();
page.setDefaultTimeout(20000);
page.on('pageerror', (e) => console.log('page error:', e.message));
const click = (t) => page.locator('button', { hasText: t }).first().click();
try {
  await click('流程模板');
  await click('写到测试通过');
  // 流程图：一个循环框包着三步，后面是合并
  await page.waitForSelector('[data-loop="fix"] [data-stage="tests"]');
  if ((await page.locator('[data-loop="fix"] [data-stage]').count()) !== 3) throw new Error('循环框里应该有三步');
  await page.waitForSelector('[data-stage="merge"]');
  await page.waitForSelector('text=最多 3 轮');
  await page.screenshot({ path: join(out, 't1-lanes.png') });
  if (await page.locator('button', { hasText: /^保存$/ }).count()) throw new Error('内置的模板不该有保存按钮');

  // 创建副本成自己的
  await click('创建副本');
  await page.fill('input[aria-label="新模板的编号"]', 'my-tested');
  await click('复制');
  await page.waitForSelector('text=my-tested　自定义');
  await page.waitForSelector('button:has-text("保存")');
  if (!existsSync(join(process.env.GAVEL_HOME, 'templates/my-tested/template.yaml'))) throw new Error('复制出来的模板没有落盘');
  await page.screenshot({ path: join(out, 't2-copied.png') });

  // 写错的模板：列表里标出来，点开指出第几行
  await page.locator('button', { hasText: 'broken' }).first().click();
  await page.waitForSelector('text=角色 nobody 没有定义');
  await page.waitForSelector('text=/第 \\d+ 行/');
  await page.screenshot({ path: join(out, 't3-broken.png') });
  console.log('templates OK');
} finally {
  await app.close();
}
