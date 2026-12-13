// 开跑前检查：演示数据目录里的服务商密钥解得开，三个接口模型和订阅都调得通。
import { launch } from './launch.mjs';
const { page, close } = await launch();
await page.waitForSelector('text=新建运行');
const withTimeout = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r('（超时）'), ms))]);
try {
  const ps = await page.evaluate(() => window.gavel.listProviders());
  console.log('服务商：', ps.map((p) => `${p.name} 密钥=${p.key} 模型=${p.models.map((m) => m.alias).join(',')}`).join('；'));
  console.log('可选模型：', (await page.evaluate(() => window.gavel.listModels())).map((m) => m.name).join(', '));
  for (const m of process.argv.slice(2)) {
    const r = await withTimeout(page.evaluate((name) => window.gavel.testApiModel(name).then((t) => `回复「${t}」`, (e) => `失败：${String(e.message ?? e).slice(0, 200)}`), m), 60000);
    console.log(m, '→', r);
  }
} finally { await close(); }
