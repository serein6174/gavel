// 一句话生成流程（隐藏窗口，用假模型）：描述流程 → 模型写出模板 → 检查通过、画出流程图 → 起编号保存 → 出现在列表里。
// GAVEL_HOME=<空目录> node test/gui-generate.mjs <截图目录>
import { _electron as electron } from 'playwright-core';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = process.argv[2] ?? '.';
const yaml = readFileSync(new URL('../templates/quick/template.yaml', import.meta.url), 'utf8').replace(/^name: .*$/m, 'name: 生成的流程');
const script = join(mkdtempSync(join(tmpdir(), 'gavel-gen-')), 'fake.json');
writeFileSync(script, JSON.stringify({ responses: [{ when: '为 Gavel 写流程模板', text: '```yaml\n' + yaml + '```' }] }));
writeFileSync(join(process.env.GAVEL_HOME, 'settings.json'), JSON.stringify({ onboarded: true }));

const app = await electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1', GAVEL_FAKE_AGENTS: script } });
const page = await app.firstWindow();
page.setDefaultTimeout(20000);
page.on('pageerror', (e) => console.log('page error:', e.message));
const click = (t) => page.locator('button', { hasText: t }).first().click();
try {
  await click('流程模板');
  await click('一句话生成');
  await page.fill('textarea[aria-label="描述想要的流程"]', '主笔改完换一个模型复核，最后合并');
  await click(/^生成$/);
  await page.waitForSelector('text=已生成，检查通过');
  await page.waitForSelector('h1:has-text("生成的流程")');
  await page.screenshot({ path: join(out, 'generate.png') });
  await page.fill('input[aria-label="新流程的编号"]', 'gen-test');
  await click('保存为新流程');
  await page.waitForSelector('text=gen-test　自定义');
  const saved = readFileSync(join(process.env.GAVEL_HOME, 'templates', 'gen-test', 'template.yaml'), 'utf8');
  if (!saved.includes('name: 生成的流程')) throw new Error('保存的内容不对');
  console.log('generate OK');
} catch (e) {
  await page.screenshot({ path: join(out, 'generate-fail.png') }).catch(() => {});
  console.log('失败：', e.message);
  process.exitCode = 1;
} finally {
  await app.close();
}
