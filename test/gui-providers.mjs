// 设置页的「API 服务商」（隐藏窗口）：添加一个API 服务商、拉取模型列表、添加模型、试调用、在新建运行里能选到。
// 密钥走环境变量，不碰系统钥匙串；接口是本机起的假服务，不访问外网。
// GAVEL_HOME=<空目录> node test/gui-providers.mjs <截图目录>
import { _electron as electron } from 'playwright-core';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? '.';
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    if (req.headers.authorization !== 'Bearer sk-gui-test') { res.writeHead(401).end('{"error":"bad key"}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'alpha-chat' }, { id: 'beta-coder' }, { id: 'gamma-mini' }] }));
    res.end(JSON.stringify({ choices: [{ message: { content: '在线' } }], usage: {} }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/v1`;

const app = await electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1', GUI_TEST_KEY: 'sk-gui-test' } });
const page = await app.firstWindow();
page.setDefaultTimeout(20000);
page.on('pageerror', (e) => console.log('page error:', e.message));
page.on('dialog', (d) => d.accept());
const click = (t) => page.locator('button', { hasText: t }).first().click();
try {
  await click('设置');
  await click('添加');
  await page.fill('input[aria-label="名称"]', '测试网关');
  await page.fill('input[aria-label="接口地址"]', 'not-a-url');
  await page.locator('button', { hasText: /^保存$/ }).last().click();
  await page.waitForSelector('text=接口地址要以 http');
  await page.fill('input[aria-label="接口地址"]', url);
  await click('更多选项');
  await page.fill('input[aria-label="环境变量名"]', 'GUI_TEST_KEY');
  await page.locator('button', { hasText: /^保存$/ }).last().click();
  await page.waitForSelector('[data-provider="测试网关"] >> text=密钥取自环境变量');

  // 一把密钥，拉出好几个模型，点两个加进来
  await click('拉取模型');
  await page.waitForSelector('text=接口提供 3 个模型');
  await page.locator('[data-provider="测试网关"] button', { hasText: 'alpha-chat' }).click();
  await page.waitForSelector('[data-model="alpha-chat"]');
  await page.locator('[data-provider="测试网关"] button', { hasText: 'beta-coder' }).click();
  await page.waitForSelector('[data-model="beta-coder"]');
  await page.locator('[data-model="alpha-chat"] button', { hasText: '试' }).click();
  await page.waitForSelector('text=alpha-chat：回复「在线」');
  // 给模型起一个显示名称：点模型名、输入、回车；之后选模型时看到的是这个名字
  await page.locator('[data-model="beta-coder"] button[title="点击设置显示名称"]').click();
  await page.fill('input[aria-label="显示名称"]', '写代码的');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-model="写代码的"]');
  await page.screenshot({ path: join(out, 'p1-providers.png') });
  const saved = readFileSync(join(process.env.GAVEL_HOME, 'settings.json'), 'utf8');
  if (saved.includes('sk-gui-test')) throw new Error('密钥明文进了设置文件');
  if (JSON.parse(saved).apiProviders[0].models.length !== 2) throw new Error('两个模型应该挂在同一个API 服务商下面');

  // 新建运行时两个模型都能选到
  await click('新建运行');
  await page.waitForSelector('[data-role-select]');
  const options = await page.locator('[data-role-select]').first().locator('option').allInnerTexts();
  for (const m of ['alpha-chat', '写代码的']) if (!options.includes(m)) throw new Error(`模型下拉里没有 ${m}：${JSON.stringify(options)}`);
  await page.screenshot({ path: join(out, 'p2-new.png') });
  console.log('providers OK');
} finally {
  await app.close();
  server.close();
}
