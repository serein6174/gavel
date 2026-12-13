// 图上编辑流程和导入导出（隐藏窗口，不调模型）：复制「小改动」→ 在最前面插入对话 → 改复核的名字 → 加运行测试进循环 → 保存；
// 再导出成文件、改个编号导入回来。另存为、打开文件的对话框在测试里换成直接给路径。
// GAVEL_HOME=<空目录> node test/gui-flow-edit.mjs <截图目录>
import { _electron as electron } from 'playwright-core';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? '.';
const root = new URL('..', import.meta.url).pathname;
const home = process.env.GAVEL_HOME;
writeFileSync(join(home, 'settings.json'), JSON.stringify({ onboarded: true }));
const bundle = join(home, 'exported.gavel-flow');

const app = await electron.launch({ args: ['.'], cwd: root, env: { ...process.env, GAVEL_HIDDEN: '1' } });
const page = await app.firstWindow();
page.setDefaultTimeout(20000);
page.on('pageerror', (e) => console.log('page error:', e.message));
page.on('dialog', (d) => d.accept());
const click = (t) => page.locator('button', { hasText: t }).first().click();
await app.evaluate(({ dialog }, file) => {
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
}, bundle);
try {
  await click('流程模板');
  await click('小改动');
  await page.waitForSelector('text=点右上角「创建副本」后');
  await click('创建副本');
  await page.fill('input[aria-label="新模板的编号"]', 'mine');
  await click(/^复制$/);
  await page.waitForSelector('text=mine　自定义');

  // 在最前面插入一步对话
  await page.locator('[data-insert=":0"]').click();
  await page.locator('[data-kind="chat"]').click();
  await page.waitForSelector('[data-stage="brief"]');
  // 改复核的名字
  await page.locator('[data-stage="verify"]').click();
  const name = page.locator('[data-flow-editor] label', { hasText: '名字' }).locator('input').first();
  await name.fill('交叉复核');
  await name.press('Enter');
  await page.waitForSelector('[data-stage="verify"] >> text=交叉复核');
  // 在循环里复核前面加运行测试，它自动算进循环的退出条件
  await page.locator('[data-insert="fix:1"]').click();
  await page.locator('[data-kind="run"]').click();
  await page.waitForSelector('[data-loop="fix"] [data-stage="tests"]');
  await page.screenshot({ path: join(out, 'edit.png') });
  if (await page.locator('text=模板有错误').count()) throw new Error('图上改完的模板不该有错');
  await page.locator('button', { hasText: /^保存$/ }).click();
  await page.waitForSelector('text=已保存');
  const saved = readFileSync(join(home, 'templates', 'mine', 'template.yaml'), 'utf8');
  for (const want of ['id: brief', 'name: 交叉复核', 'until: verify.passed and tests.passed', '# 同一项连续两轮没修好时换它来修']) {
    if (!saved.includes(want)) throw new Error(`保存的模板里没有：${want}`);
  }

  // 导出，再导入成另一个编号
  await click('导出');
  await page.waitForSelector('text=已导出：exported.gavel-flow');
  if (!readFileSync(bundle, 'utf8').includes('交叉复核')) throw new Error('导出的文件不对');
  await page.locator('button', { hasText: /^导入$/ }).first().click();
  await page.waitForSelector('[data-import] >> text=会在你电脑上执行的命令');
  await page.waitForSelector('[data-import] >> text=npm test');
  await page.screenshot({ path: join(out, 'import.png') });
  if ((await page.inputValue('input[aria-label="导入后的编号"]')) !== 'mine-2') throw new Error('编号撞了应该自动换一个');
  await page.locator('[data-import] button', { hasText: /^导入$/ }).click();
  await page.waitForSelector('text=mine-2　自定义');
  console.log('flow-edit OK');
} catch (e) {
  await page.screenshot({ path: join(out, 'flow-edit-fail.png') }).catch(() => {});
  console.log('失败：', e.message);
  process.exitCode = 1;
} finally {
  await app.close();
}
