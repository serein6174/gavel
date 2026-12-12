// 自动档、跑命令、叫你的原因、原因标签在界面里走一遍（隐藏窗口，用假模型，不调真实模型）：
// GAVEL_HOME=<空目录> GAVEL_FAKE_AGENTS=<假模型脚本> node test/gui-checked.mjs <截图目录> <测试仓库>
// 假模型脚本用 test/engine/fake/default.json 的副本（复核第一次不通过）。
import { _electron as electron } from 'playwright-core';
import { cpSync } from 'node:fs';
import { join } from 'node:path';

const [out, repo] = process.argv.slice(2);
const root = new URL('..', import.meta.url).pathname;
// 测试用的流程模板放进数据目录，和自己写的模板走同一条路
cpSync(join(root, 'test/fixtures/templates/checked'), join(process.env.GAVEL_HOME, 'templates/checked'), { recursive: true });

const app = await electron.launch({ args: ['.'], cwd: root, env: { ...process.env, GAVEL_HIDDEN: '1' } });
const page = await app.firstWindow();
page.setDefaultTimeout(20000);
page.on('pageerror', (e) => console.log('page error:', e.message));
const click = (t) => page.locator('button', { hasText: t }).first().click();
const card = (title) => page.waitForSelector(`h2:has-text("${title}")`);
try {
  await page.click('text=＋ 新建运行');
  await page.fill('input[placeholder^="/Users"]', repo);
  await page.fill('textarea', '加一个问候函数');
  await page.selectOption('select[aria-label="流程"]', { label: '写到检查通过（自己的）' });
  // 模板里的参数和预算带着默认值显示出来
  await page.waitForSelector('input[value="grep -q 修订 greet.js"]');
  if ((await page.inputValue('input[aria-label="花费上限"]')) !== '5') throw new Error('花费上限没有带出模板里写的 5');
  await page.screenshot({ path: join(out, 'k1-new.png') });
  await click('开始');

  // 主笔自动通过；跑命令之前先问
  await card('允许「检查」执行这条命令吗？');
  await page.screenshot({ path: join(out, 'k2-allow.png') });
  await click('允许，这个仓库以后不再问');

  // 检查第一次不过 → 自动打回 → 修好 → 检查通过 → 复核不通过，出状况才叫人
  await card('拍板：复核结论');
  await page.waitForSelector('text=叫你的原因：');
  await page.screenshot({ path: join(out, 'k3-why.png') });
  await click('仍然接受');
  await page.waitForSelector('text=原因（可不选）');
  await click('问题太小，不值得修');
  await page.screenshot({ path: join(out, 'k4-reason.png') });
  await click('提交');
  await card('合并到仓库');
  await click('先不合并');
  await page.waitForSelector('header >> text=已完成');
  await page.screenshot({ path: join(out, 'k5-done.png') });
  console.log('checked OK');
} finally {
  await app.close();
}
