// 接上正在跑的演示实例，等复核结论的卡片一出来就接受（小瑕疵不再退回）。
// node test/demo/accept.mjs <运行编号>
import { chromium } from 'playwright-core';
const id = process.argv[2];
const browser = await chromium.connectOverCDP('http://127.0.0.1:9333');
const page = browser.contexts()[0].pages()[0];
const until = Date.now() + 20 * 60_000;
while (Date.now() < until) {
  const run = (await page.evaluate(() => window.gavel.listRuns())).find((r) => r.id === id);
  if (!run || run.status === 'done' || run.status === 'error') { console.log('运行已经', run?.status); break; }
  if (run.status === 'waiting' && /结论$/.test(run.card?.title ?? '')) {
    await page.evaluate(([i]) => window.gavel.answer(i, { key: 'y' }), [id]);
    console.log(new Date().toISOString().slice(11, 19), '已接受：', run.card.actions.find((a) => a.key === 'y').label, '｜遗留问题', (run.card.issues ?? []).length, '条');
    break;
  }
  await new Promise((r) => setTimeout(r, 300));
}
await browser.close();
