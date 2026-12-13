// 文档领域：在一个普通文件夹（不是 git 仓库）里写文档，交付是把成稿放回文件夹。
import './env.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRun, drive } from '../../src/engine/driver.ts';
import { stageArtifacts, runTemplate } from '../../src/engine/status.ts';
import { loadRun } from '../../src/state.ts';
import { readCalls, useFakeWith, type FakeResponse } from './helpers.ts';
import { ScriptedDesk, type ScriptedAnswer } from './scripted-desk.ts';

Math.random = () => 0.1;
const Y = (title: string): ScriptedAnswer => ({ title, answer: { key: 'y' } });

function makeFolder(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gavel-test-docs-')));
  writeFileSync(join(dir, '数据.md'), '去年收入 120 万。\n');
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'node_modules', 'big.js'), 'x');
  return dir;
}

const PASS = { verdict: 'pass', summary: '都满足。', items: [{ id: 'R1', title: '有结论', status: 'pass', evidence: '第一节' }], issues: [] };
const FAIL = { verdict: 'fail', summary: '缺结论。', items: [{ id: 'R1', title: '有结论', status: 'fail', evidence: '全文没有' }], issues: ['补上结论'] };
const docs = (verify: unknown[]): FakeResponse[] => [
  { when: '用户已确认方向', structured: { title: '年度方案', purpose: '定明年预算', audience: '老板', background: '有去年的数据', decided: '无', constraints: ['一页'], non_goals: [], acceptance: [{ id: 'R1', text: '有结论' }] } },
  { when: '你是写作共创伙伴', text: '想给谁看？' },
  { when: '负责独立出一份大纲', text: '# 大纲\n- S1 结论' },
  { when: '你是大纲评审', structured: { scores: [{ criterion: '切题', jia: 8, yi: 7, note: '甲更贴' }], recommendation: '甲', rationale: '甲更好。', final_outline: '# 定稿大纲\n- S1 结论【甲】' } },
  { when: '请逐条修改文档', text: '已补结论。', writes: { '方案.md': '# 年度方案\n\n结论：增加预算。\n' } },
  { when: '你是主笔，在一个文件夹里', text: '写了 方案.md。', writes: { '方案.md': '# 年度方案\n\n去年收入 120 万。\n' } },
  ...verify.map((structured, i) => ({ when: '你是复核编辑', structured, ...(i < verify.length - 1 ? { times: 1 } : {}) })),
];

test('改文档：在普通文件夹里写，复核看得到成稿，最后放回文件夹', async () => {
  const folder = makeFolder();
  const script = useFakeWith(() => docs([FAIL, PASS]));
  const run = await createRun(folder, '写一页年度方案', 'doc-quick');
  assert.equal(run.workspace.kind, 'folder');
  assert.equal(run.workspace.repo, folder);
  assert.ok(existsSync(join(run.workspace.path, '数据.md')), '参考材料拷进了工作副本');
  assert.ok(!existsSync(join(run.workspace.path, 'node_modules')), '依赖目录不拷');
  assert.ok(!existsSync(join(folder, '.git')), '不往用户的文件夹里放版本库');

  const desk = new ScriptedDesk({ answers: [
    Y('主笔产出'),
    { title: '复核结论', answer: { key: 'f', issues: ['补上结论'], text: '' } },
    Y('主笔产出'), Y('复核结论'), Y('将成稿放回文件夹'),
  ] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);

  // 拍板时成稿本身排在最前面
  assert.deepEqual(desk.cards[0].artifacts, [{ kind: 'markdown', label: '方案.md' }, { kind: 'diff', label: '完整改动' }, { kind: 'markdown', label: '执行日志' }]);
  assert.deepEqual(desk.cards[4].actions, ['放回文件夹', '暂不放回，自行处理']);

  const calls = readCalls(script);
  assert.equal(calls[0].cwd, run.workspace.path);
  assert.match(calls[0].prompt, /^## 需求\n写一页年度方案\n\n没有单独的大纲/);
  // 复核是只读的，但在工作副本里看，并且成稿原文直接给了它
  assert.equal(calls[1].access, 'read');
  assert.equal(calls[1].cwd, run.workspace.path);
  assert.match(calls[1].prompt, /# 成稿\n\n## 方案\.md\n# 年度方案\n\n去年收入 120 万。/);
  assert.match(calls[2].prompt, /^复核发现了以下问题，请逐条修改文档[\s\S]*1\. 补上结论\n/);
  assert.ok(calls[2].resume);

  assert.equal(readFileSync(join(folder, '方案.md'), 'utf8'), '# 年度方案\n\n结论：增加预算。\n');
  assert.ok(desk.notices.some((n) => n.level === 'ok' && n.text.startsWith(`已放回 ${folder}`)));
  assert.ok(run.decisions.some((d) => d.stage === 'export' && d.action === 'merged'));
});

test('放回时发现文件夹里的同名文件被改过：不覆盖，说明原因，处理后可以再来', async () => {
  const folder = makeFolder();
  writeFileSync(join(folder, '方案.md'), '旧稿\n');
  useFakeWith(() => docs([PASS]));
  const run = await createRun(folder, '重写方案', 'doc-quick');
  // 运行期间用户自己改了文件夹里的稿子
  writeFileSync(join(folder, '方案.md'), '我手改过的旧稿\n');
  const desk = new ScriptedDesk({ answers: [Y('主笔产出'), Y('复核结论'), Y('将成稿放回文件夹')] });
  await drive(run, desk);
  assert.equal(run.done, false);
  assert.equal(readFileSync(join(folder, '方案.md'), 'utf8'), '我手改过的旧稿\n');
  assert.ok(desk.notices.some((n) => n.level === 'error' && n.text.includes('未覆盖：方案.md')));

  writeFileSync(join(folder, '方案.md'), '旧稿\n');
  const desk2 = new ScriptedDesk({ answers: [Y('将成稿放回文件夹')] });
  await drive(await loadRun(run.id), desk2);
  assert.equal(readFileSync(join(folder, '方案.md'), 'utf8'), '# 年度方案\n\n去年收入 120 万。\n');
});

test('写文档：定方向 → 两份大纲 → 评审 → 主笔 → 复核，用的是文档自己的提示词和产物', async () => {
  const folder = makeFolder();
  const script = useFakeWith(() => docs([PASS]));
  const run = await createRun(folder, '写年度方案', 'doc');
  const desk = new ScriptedDesk({ chat: [null], answers: [Y('写作简报'), Y('两份大纲'), Y('定稿大纲'), Y('主笔产出'), Y('复核结论'), { title: '放回文件夹', answer: { key: 'n' } }] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  assert.deepEqual(desk.cards.map((c) => c.title), ['待确认：写作简报', '待确认：两份大纲', '待确认：定稿大纲', '待确认：主笔产出', '待确认：复核结论', `将成稿放回文件夹 ${folder.split('/').at(-1)}？`]);
  assert.deepEqual(desk.cards[1].artifacts.map((a) => a.label), ['大纲 A', '大纲 B']);
  assert.ok(desk.cards[2].actions.includes('不采纳评审结果，直接采用大纲 A 原文'));

  const calls = readCalls(script);
  assert.equal(calls[0].cwd, folder, '只读的步骤直接看文件夹');
  assert.match(calls[2].prompt, /^下面是已定稿的写作简报。[\s\S]*## 要求\n- \*\*R1\*\* 有结论/);
  assert.match(calls[4].prompt, /## 写作简报[\s\S]*## 大纲甲\n# 大纲[\s\S]*## 大纲乙[\s\S]*输出一份\*\*定稿大纲\*\*/);
  assert.match(calls[5].prompt, /## 写作简报[\s\S]*## 定稿大纲\n# 定稿大纲[\s\S]*请开始写。/);
  assert.ok(!existsSync(join(folder, '方案.md')), '选了先不放回，文件夹不该被动过');

  // 评分表记下了候选叫什么，历史里能看到成稿之外的各步产出
  const t = await runTemplate(run);
  const review = stageArtifacts(run, t, 'review').artifacts[0];
  assert.ok(review.kind === 'review' && JSON.parse(readFileSync(review.json, 'utf8')).label === '大纲');
});

test('文档流程要一个文件夹；领域写错、动作写错都校验不过', async () => {
  await assert.rejects(createRun('/no/such/folder', '需求', 'doc-quick'), /不是一个文件夹/);
  const { loadTemplate } = await import('../../src/template/load.ts');
  const { codePack } = await import('../../src/packs/code/index.ts');
  const { BUILTIN_TEMPLATES } = await import('../../src/paths.ts');
  const text = readFileSync(join(BUILTIN_TEMPLATES, 'doc-quick', 'template.yaml'), 'utf8');
  const variant = (edit: (s: string) => string) => {
    const dir = join(mkdtempSync(join(tmpdir(), 'gavel-test-tpl-')), 'x');
    mkdirSync(dir);
    writeFileSync(join(dir, 'template.yaml'), edit(text));
    return dir;
  };
  await assert.rejects(loadTemplate(variant((s) => s.replace('domain: docs', 'domain: music')), codePack), /没有名为 music 的领域（可用：code、docs）/);
  await assert.rejects(loadTemplate(variant((s) => s.replace('action: export', 'action: merge')), codePack), /写文档的流程里，deliver 的 action 要写 export/);
  await assert.rejects(loadTemplate(variant((s) => s.replace('prompt: builtin:write-from-request', 'prompt: builtin:execute')), codePack), /没有内置提示词 execute/);
});

test('主笔写出的文稿你可以直接改：改完是新的一版，复核看到的是你改过的', async () => {
  const folder = makeFolder();
  const script = useFakeWith(() => docs([PASS]));
  const run = await createRun(folder, '写一页年度方案', 'doc-quick');
  const desk = new ScriptedDesk({ answers: [
    { title: '主笔产出', answer: { key: 'e0' }, write: '# 年度方案\n\n我自己改的一句。\n' },
    { title: '主笔产出', answer: { key: 'e0' }, write: '   ' },
    Y('主笔产出'), Y('复核结论'), Y('将成稿放回文件夹'),
  ] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  assert.ok(desk.cards[0].actions.includes('编辑文稿'));
  assert.deepEqual(run.nodes.write.attempts.map((a) => a.by), ['author', 'human']);
  assert.ok(desk.notices.some((n) => n.text === '编辑后的内容为空，已保留原版本'));
  // 复核拿到的成稿、最后放回文件夹的，都是你改过的那一版
  assert.match(readCalls(script)[1].prompt, /## 方案\.md\n# 年度方案\n\n我自己改的一句。/);
  assert.equal(readFileSync(join(folder, '方案.md'), 'utf8'), '# 年度方案\n\n我自己改的一句。\n');
  assert.ok(run.decisions.some((d) => d.stage === 'write' && d.action === 'edit' && d.note === '方案.md'));
});

test('同一项连续两轮没修好：退回时带复核原话，这一轮只修它，并换人来修', async () => {
  const folder = makeFolder();
  const script = useFakeWith(() => docs([FAIL, FAIL, PASS]));
  const run = await createRun(folder, '写一页年度方案', 'doc-quick', { fixer: 'codex' });
  const back = { title: '复核结论', answer: { key: 'f', issues: ['补上结论'], text: '' } };
  const desk = new ScriptedDesk({ answers: [Y('主笔产出'), back, Y('主笔产出'), back, Y('主笔产出'), Y('复核结论'), Y('将成稿放回文件夹')] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);

  const fixes = readCalls(script).filter((c) => c.prompt.includes('请逐条修改文档'));
  assert.equal(fixes.length, 2);
  // 第一次退回：主笔自己修，续接原来的会话，看得到复核判不通过的原话
  assert.equal(fixes[0].agent, 'claude');
  assert.ok(fixes[0].resume);
  assert.match(fixes[0].prompt, /## 复核判不通过的项和原话\n\n- R1　有结论\n  全文没有\n\n## 修改要求\n\n1\. 补上结论\n/);
  assert.match(fixes[0].prompt, /不要靠放弃或弱化原定要求来过关/);
  assert.doesNotMatch(fixes[0].prompt, /连续没有通过/);
  // 第二次退回：R1 已经连续两轮没过，换「换人修复」的模型，不续接会话，带上最初的输入
  assert.equal(fixes[1].agent, 'codex');
  assert.equal(fixes[1].resume, null);
  assert.match(fixes[1].prompt, /^你接手一份别人做到一半的工作[\s\S]*# 这份工作最初的输入\n\n## 需求\n写一页年度方案/);
  assert.match(fixes[1].prompt, /## 连续没有通过的项：本轮只修这几项\n\n- R1　有结论（已连续 2 轮未通过）/);
  assert.match(fixes[1].prompt, /先在回复里写清楚：前几轮的修法为什么没有被接受/);
  assert.ok(desk.notices.some((n) => n.text.includes('这一轮换「换人修复」（codex）来修')));
});

test('没有指定换谁修：连续没过时仍由主笔修，但只修那几项', async () => {
  const folder = makeFolder();
  const script = useFakeWith(() => docs([FAIL, FAIL, PASS]));
  const run = await createRun(folder, '写一页年度方案', 'doc-quick');
  assert.equal(run.roles.fixer, '');
  const back = { title: '复核结论', answer: { key: 'f', issues: ['补上结论'], text: '' } };
  await drive(run, new ScriptedDesk({ answers: [Y('主笔产出'), back, Y('主笔产出'), back, Y('主笔产出'), Y('复核结论'), Y('将成稿放回文件夹')] }));
  const fixes = readCalls(script).filter((c) => c.prompt.includes('请逐条修改文档'));
  assert.deepEqual(fixes.map((c) => c.agent), ['claude', 'claude']);
  assert.ok(fixes[1].resume);
  assert.match(fixes[1].prompt, /^复核发现了以下问题[\s\S]*## 连续没有通过的项：本轮只修这几项/);
});

test('主笔认为修不了：不改稿，先出卡让你决定；你给了决定再接着修', async () => {
  const folder = makeFolder();
  const script = useFakeWith(() => {
    const list = docs([FAIL, PASS]);
    const i = list.findIndex((r) => r.when === '请逐条修改文档');
    list.splice(i, 0, { when: '请逐条修改文档', times: 1, text: '【需要决定】\n一页的篇幅放不下结论和数据。\n1. 放宽到两页\n2. 删掉数据' });
    return list;
  });
  const run = await createRun(folder, '写一页年度方案', 'doc-quick');
  const desk = new ScriptedDesk({ answers: [
    Y('主笔产出'),
    { title: '复核结论', answer: { key: 'f', issues: ['补上结论'], text: '' } },
    { title: '主笔无法按要求修复，需要你决定', answer: { key: 'r', text: '放宽到两页' } },
    Y('主笔产出'), Y('复核结论'), Y('将成稿放回文件夹'),
  ] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  assert.deepEqual(desk.cards[2].actions.slice(0, 3), ['保持现状，交给复核', '编辑文稿', '给出决定，继续修改']);
  const fixes = readCalls(script).filter((c) => c.prompt.includes('请逐条修改文档'));
  assert.match(fixes[1].prompt, /放宽到两页/);
  assert.ok(!desk.notices.some((n) => n.text === '本轮没有产生改动'));
});

test('运行环境说明：没有浏览器时让复核把验不了的项标成待人工验收；勾选真实环境验收后，结果交给复核、截图上确认卡', async () => {
  const { setPageChecker } = await import('../../src/page-check.ts');
  const MANUAL = { verdict: 'pass', summary: '逻辑都对，界面要人看。', items: [{ id: 'R1', title: '有结论', status: 'pass', evidence: '第一节' }, { id: 'R2', title: '手机上好用', status: 'manual', evidence: '没有浏览器，无法验证' }], issues: [] };

  // 没勾选：只有环境说明
  let folder = makeFolder();
  let script = useFakeWith(() => docs([MANUAL]));
  let run = await createRun(folder, '写一页年度方案', 'doc-quick');
  let desk = new ScriptedDesk({ answers: [Y('主笔产出'), Y('复核结论'), Y('将成稿放回文件夹')] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done, 'manual 的项不算不通过');
  let calls = readCalls(script);
  assert.match(calls[0].prompt, /\n\n## 运行环境\n- 这里没有可以由你操作的浏览器[\s\S]*做复核时把这类项标成 manual（待人工验收）/);
  assert.doesNotMatch(calls[0].prompt, /真实环境验收/);
  assert.deepEqual(desk.cards[0].artifacts.map((a) => a.label), ['方案.md', '完整改动', '执行日志']);

  // 勾选了：主笔写完自动查一次页面
  const seen: string[] = [];
  setPageChecker(async (file, outDir, sizes) => {
    seen.push(file);
    const views = sizes.map((s) => { const f = join(outDir, `page-${s.width}.png`); writeFileSync(f, 'png'); return { ...s, file: f, overflow: s.width === 375, scrollWidth: s.width === 375 ? 412 : s.width }; });
    return { errors: ['Uncaught TypeError: x is not a function'], views };
  });
  try {
    folder = makeFolder();
    writeFileSync(join(folder, 'index.html'), '<h1>方案</h1>');
    script = useFakeWith(() => docs([MANUAL]));
    run = await createRun(folder, '写一页年度方案', 'doc-quick', {}, { pageCheck: true });
    desk = new ScriptedDesk({ answers: [Y('主笔产出'), Y('复核结论'), Y('将成稿放回文件夹')] });
    await drive(run, desk);
    assert.ok(desk.exhausted && run.done);
    assert.equal(seen[0], join(run.workspace.path, 'index.html'));
    calls = readCalls(script);
    assert.match(calls[0].prompt, /这次运行开启了真实环境验收/);
    const verify = calls.find((c) => c.system.includes('你是复核编辑'))!;
    assert.match(verify.prompt, /## 真实环境验收的结果\nGavel 在隐藏的浏览器里打开了 index\.html[\s\S]*控制台报错 1 条：\n  - Uncaught TypeError[\s\S]*手机宽度（375px）：有横向溢出，内容宽 412px/);
    assert.deepEqual(desk.cards[0].artifacts.map((a) => a.label), ['方案.md', '真实环境验收', '完整改动', '执行日志']);
    assert.ok(desk.notices.some((n) => n.level === 'warn' && n.text === '真实环境验收：控制台报错 1 条，手机宽度有横向溢出'));
  } finally { setPageChecker(undefined); }
});
