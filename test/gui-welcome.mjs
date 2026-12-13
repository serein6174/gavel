// 首次打开的引导（隐藏窗口）：空数据目录打开就是引导；检测订阅命令行；在引导里添加 API 服务商和模型；
// 服务商查不到价格时模型标「价格未知」，手动填价格后标记消失；走完引导进入新建页，下次不再出现。
// 密钥走环境变量，不碰系统钥匙串；接口是本机起的假服务，不访问外网。
// GAVEL_HOME=<空目录> node test/gui-welcome.mjs <截图目录>
import { _electron as electron } from 'playwright-core';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? '.';
const server = createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer sk-gui-test') { res.writeHead(401).end('{"error":"bad key"}'); return; }
  res.writeHead(200, { 'content-type': 'application/json' });
  // 模型列表不带价格，也没有价目接口
  if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'alpha-chat' }, { id: 'beta-coder' }] }));
  res.writeHead(404).end('{}');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/v1`;

const launch = () => electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1', GUI_TEST_KEY: 'sk-gui-test' } });
let app = await launch();
let page = await app.firstWindow();
page.setDefaultTimeout(20000);
page.on('pageerror', (e) => console.log('page error:', e.message));
const click = (t) => page.locator('button', { hasText: t }).first().click();
try {
  await page.waitForSelector('text=欢迎使用 Gavel');
  // 三个命令行都检测完（装没装都行）
  await page.waitForFunction(() => document.querySelectorAll('[data-cli]').length === 3 && !document.body.innerText.includes('检测中…'));
  console.log('命令行检测：', (await page.locator('[data-cli]').allInnerTexts()).map((t) => t.split('\n')[0]).join(' | '));

  await click('添加');
  await page.locator('button', { hasText: 'DeepSeek' }).click();
  if ((await page.inputValue('input[aria-label="接口地址"]')) !== 'https://api.deepseek.com/v1') throw new Error('预设没有填好地址');
  await page.fill('input[aria-label="名称"]', '测试网关');
  await page.fill('input[aria-label="接口地址"]', url);
  await click('更多选项');
  await page.fill('input[aria-label="环境变量名"]', 'GUI_TEST_KEY');
  await page.locator('button', { hasText: /^保存$/ }).last().click();
  await page.waitForSelector('[data-provider="测试网关"] >> text=计价：人民币');
  await page.locator('[data-provider="测试网关"] button', { hasText: '拉取模型' }).click();
  await page.locator('[data-provider="测试网关"] button', { hasText: 'alpha-chat' }).click();
  await page.waitForSelector('[data-model="alpha-chat"] >> text=价格未知');
  await page.waitForSelector('text=已可用：');
  await page.screenshot({ path: join(out, 'welcome.png') });

  // 手动填价格
  await page.locator('[data-model="alpha-chat"] button', { hasText: '价格未知' }).click();
  await page.fill('input[aria-label="输入"]', '2');
  await page.fill('input[aria-label="输出"]', '8');
  await page.screenshot({ path: join(out, 'welcome-price.png') });
  await page.locator('[data-provider="测试网关"] button', { hasText: /^保存$/ }).click();
  await page.waitForSelector('[data-model="alpha-chat"] >> button:text-is("价格")');
  const saved = JSON.parse(readFileSync(join(process.env.GAVEL_HOME, 'settings.json'), 'utf8')).apiProviders[0];
  const m = saved.models.find((x) => x.id === 'alpha-chat');
  if (saved.currency !== 'CNY' || m.priceIn !== 2 || m.priceOut !== 8 || m.priceManual !== true) throw new Error('价格没存对：' + JSON.stringify(saved));
  if (JSON.stringify(saved).includes('sk-gui-test')) throw new Error('密钥明文进了设置文件');

  await click('开始使用');
  await page.waitForSelector('text=描述你的需求');
  if (!JSON.parse(readFileSync(join(process.env.GAVEL_HOME, 'settings.json'), 'utf8')).onboarded) throw new Error('没有记下引导已完成');
  await app.close();

  // 再打开：不再出现引导；设置页能重新打开
  app = await launch();
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  await page.waitForSelector('text=描述你的需求');
  if (await page.locator('text=欢迎使用 Gavel').count()) throw new Error('引导又出现了');
  await click('设置');
  await click('打开新手引导');
  await page.waitForSelector('text=欢迎使用 Gavel');
  console.log('引导：通过');
} catch (e) {
  await page.screenshot({ path: join(out, 'welcome-fail.png') }).catch(() => {});
  console.log('失败：', e.message);
  process.exitCode = 1;
} finally {
  await app.close();
  server.close();
}
