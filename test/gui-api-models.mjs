// 设置页的「自定义模型」（隐藏窗口）：登记一个接口模型、试着调用、在新建运行里能选到、再删掉。
// 密钥走环境变量，不碰系统钥匙串；接口是本机起的假服务，不访问外网。
// GAVEL_HOME=<空目录> node test/gui-api-models.mjs <截图目录>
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
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: '在线' } }], usage: {} }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/v1`;

const app = await electron.launch({ args: ['.'], cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, GAVEL_HIDDEN: '1', GUI_TEST_KEY: 'sk-gui-test' } });
const page = await app.firstWindow();
page.setDefaultTimeout(20000);
page.on('pageerror', (e) => console.log('page error:', e.message));
const click = (t) => page.locator('button', { hasText: t }).first().click();
try {
  await click('设置');
  await click('添加模型');
  await page.fill('input[aria-label="名字"]', 'Bad Name');
  await page.fill('input[aria-label="模型名"]', 'test-chat');
  await page.fill('input[aria-label="接口地址"]', url);
  await click('保存模型');
  await page.waitForSelector('text=名字只能用小写字母');
  await page.fill('input[aria-label="名字"]', 'mymodel');
  await click('更多选项');
  await page.fill('input[aria-label="环境变量名"]', 'GUI_TEST_KEY');
  await page.screenshot({ path: join(out, 'a1-form.png') });
  await click('保存模型');
  await page.waitForSelector('[data-api-model="mymodel"] >> text=密钥来自环境变量');
  await click('试一下');
  await page.waitForSelector('text=回复：在线');
  await page.screenshot({ path: join(out, 'a2-tested.png') });
  const saved = JSON.parse(readFileSync(join(process.env.GAVEL_HOME, 'settings.json'), 'utf8'));
  if (JSON.stringify(saved).includes('sk-gui-test')) throw new Error('密钥明文进了设置文件');

  // 新建运行时能选到，并标明是接口模型
  await click('新建运行');
  await page.waitForSelector('select[aria-label="流程"] option', { state: 'attached' });
  const options = await page.locator('main .grid select').first().locator('option').allInnerTexts();
  if (!options.includes('mymodel（接口）')) throw new Error(`模型下拉里没有新登记的模型：${JSON.stringify(options)}`);

  page.on('dialog', (d) => d.accept());
  await click('设置');
  await page.locator('[data-api-model="mymodel"] button', { hasText: '删除' }).click();
  await page.waitForSelector('[data-api-model="mymodel"]', { state: 'detached' });
  console.log('api models OK');
} finally {
  await app.close();
  server.close();
}
