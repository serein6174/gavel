// 用真实模型跑一个演示场景（隐藏窗口），边跑边截图。
// GAVEL_HOME=<演示数据目录> node test/demo/drive.mjs <场景.json> <截图目录>
// 新建运行、回答决策卡走的是界面背后的同一套接口；画面只用来截图。
import { launch } from './launch.mjs';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const [file, out] = process.argv.slice(2);
const sc = JSON.parse(readFileSync(file, 'utf8'));
mkdirSync(out, { recursive: true });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { page, close } = await launch(process.env.GAVEL_DEMO_PORT ? Number(process.env.GAVEL_DEMO_PORT) : undefined);
page.on('pageerror', (e) => log('页面报错：', e.message));
await page.waitForSelector('text=新建运行');

// 接着之前的编号截
let shots = readdirSync(out).filter((f) => f.startsWith(`${sc.id}-`)).length;
const shot = async (name) => {
  const f = join(out, `${sc.id}-${String(++shots).padStart(2, '0')}-${name.replace(/[\\/:：？?「」\s]+/g, '_').slice(0, 40)}.png`);
  await page.screenshot({ path: f }).catch((e) => log('截图失败', e.message));
};

try {
  let id = process.env.RESUME;
  // 给了 RESUME 就接着那次运行（上次出错或中断的），不新建
  if (id) await page.evaluate((i) => window.gavel.resume(i), id);
  else {
  // 新建页：填好需求、选好流程和模型，截一张
  await page.click('text=＋ 新建运行');
  await page.waitForSelector('[data-template]');
  await page.fill('textarea[aria-label="需求"]', sc.request);
  await page.fill('input[aria-label="仓库"], input[aria-label="文件夹"]', sc.repo);
  await page.click(`[data-template="${sc.template}"]`);
  await sleep(600);
  for (const [role, model] of Object.entries(sc.roles)) await page.selectOption(`select[data-role-select="${role}"]`, model);
  for (const [stage, choice] of Object.entries(sc.decisionsByStage ?? {})) {
    await page.selectOption(`select[data-decision-stage="${stage}"]`, choice);
  }
  if (sc.pageCheck) await page.check('input[aria-label="真实环境验收"]');
  await sleep(400);
  await shot('新建');

  const need = await page.evaluate(([repo, t]) => window.gavel.inspectWorkspace(repo, t), [sc.repo, sc.template]);
  if (!need.ok) { log('工作区要先建：', need.message.split('\n')[0]); await page.evaluate(([repo, t]) => window.gavel.initWorkspace(repo, t), [sc.repo, sc.template]); }
  id = await page.evaluate(([s]) => window.gavel.newRun(s.repo, s.request, s.template, s.roles, { params: s.params, budgetUsd: s.budgetUsd, pageCheck: !!s.pageCheck, decisionsByStage: s.decisionsByStage }), [sc]);
  }
  log('运行', id);
  await page.click('text=＋ 新建运行');
  await sleep(500);

  const chat = [...(sc.chat ?? [])];
  let sendBacks = 0;
  let lastKey = '';
  let lastStage = '';
  const started = Date.now();
  for (;;) {
    if (Date.now() - started > (sc.maxMinutes ?? 90) * 60_000) { log('超过时限，停止'); process.exitCode = 1; break; }
    const run = (await page.evaluate(() => window.gavel.listRuns())).find((r) => r.id === id);
    const at = run.stages.find((s) => s.status !== 'final')?.name ?? '完成';
    const open = async () => { await page.locator('aside button', { hasText: sc.request.split('\n')[0].slice(0, 12) }).first().click().catch(() => {}); await sleep(1500); };
    if (run.status === 'running') {
      // 每进到新的一步，在它跑着的时候截一张
      if (at !== lastStage) { lastStage = at; log('进行中：', at, `接口 $${run.costApiUsd.toFixed(3)} 订阅折算 $${(run.costUsd - run.costApiUsd).toFixed(2)}`); await sleep(20000); await open(); await shot(`进行中-${at}`); }
      await sleep(5000);
      continue;
    }
    if (run.status === 'done') { await open(); await shot('完成'); log('完成。', `接口 $${run.costApiUsd.toFixed(3)} 订阅折算 $${(run.costUsd - run.costApiUsd).toFixed(2)}`); break; }
    if (run.status === 'error' || run.status === 'paused') { await open(); await shot('出错'); log('停了：', run.status, run.error ?? ''); process.exitCode = 1; break; }
    if (run.status === 'chat') {
      const key = `chat-${run.chat.length}`;
      if (key === lastKey) { await sleep(3000); continue; }
      lastKey = key;
      await open(); await shot('对话');
      const text = chat.shift() ?? null;
      log(text === null ? '对话：确定方向' : `对话：回复「${text.slice(0, 30)}…」`);
      await page.evaluate(([i, t]) => window.gavel.chat(i, t), [id, text]);
      await sleep(3000);
      continue;
    }
    if (run.status === 'waiting' && run.card) {
      const c = run.card;
      const key = `${c.title}-${run.stages.map((s) => s.status).join('')}-${sendBacks}`;
      if (key === lastKey) { await sleep(3000); continue; }
      lastKey = key;
      await open(); await shot(c.title);
      // 预算是用户定的上限：到了就停下，不替他追加
      if (/预算上限/.test(c.title)) { log(`到了预算上限，停下：${c.title}`); process.exitCode = 1; break; }
      const manualBrief = run.stages.find((s) => s.status !== 'final');
      if (sc.decisionsByStage && !(manualBrief?.kind === 'chat' && sc.decisionsByStage[manualBrief.id] === 'manual' && /^待确认：/.test(c.title))) {
        throw new Error(`预设运行出现额外人工环节：${c.title}`);
      }
      const has = (k) => c.actions.some((a) => a.key === k);
      let ans = { key: 'y' };
      if (/无法按要求修复/.test(c.title)) ans = { key: 'r', text: sc.onBlocked ?? '按你列的第一个办法处理。' };
      else if (/结论$/.test(c.title) && has('f') && /^仍然接受/.test(c.actions.find((a) => a.key === 'y').label) && sendBacks < (sc.maxSendBacks ?? 2)) { ans = { key: 'f', issues: c.issues ?? [], text: '' }; sendBacks += 1; }
      else if (/请求执行一条命令/.test(c.title)) ans = { key: 'a' };
      log(`卡片「${c.title}」→ ${c.actions.find((a) => a.key === ans.key)?.label ?? ans.key}`, c.summary && /连续未通过/.test(c.summary) ? `｜${c.summary}` : '', c.why ? `｜原因：${c.why.slice(0, 80)}` : '');
      await page.evaluate(([i, a]) => window.gavel.answer(i, a), [id, ans]);
      await sleep(3000);
      continue;
    }
    await sleep(3000);
  }
} catch (e) {
  process.exitCode = 1;
  log('驱动脚本出错：', e?.message ?? e);
  await shot('脚本出错');
} finally {
  await close();
}
