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
    Y('主笔产出'), Y('复核结论'), Y('把写好的内容放回文件夹'),
  ] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);

  // 拍板时成稿本身排在最前面
  assert.deepEqual(desk.cards[0].artifacts, [{ kind: 'markdown', label: '方案.md' }, { kind: 'diff', label: '完整改动' }, { kind: 'markdown', label: '执行日志' }]);
  assert.deepEqual(desk.cards[4].actions, ['放回文件夹', '先不放回，我自己处理']);

  const calls = readCalls(script);
  assert.equal(calls[0].cwd, run.workspace.path);
  assert.match(calls[0].prompt, /^## 需求\n写一页年度方案\n\n没有单独的大纲/);
  // 复核是只读的，但在工作副本里看，并且成稿原文直接给了它
  assert.equal(calls[1].access, 'read');
  assert.equal(calls[1].cwd, run.workspace.path);
  assert.match(calls[1].prompt, /# 成稿\n\n## 方案\.md\n# 年度方案\n\n去年收入 120 万。/);
  assert.match(calls[2].prompt, /^复核发现了以下问题，请逐条修改文档[\s\S]*1\. 补上结论$/);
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
  const desk = new ScriptedDesk({ answers: [Y('主笔产出'), Y('复核结论'), Y('把写好的内容放回文件夹')] });
  await drive(run, desk);
  assert.equal(run.done, false);
  assert.equal(readFileSync(join(folder, '方案.md'), 'utf8'), '我手改过的旧稿\n');
  assert.ok(desk.notices.some((n) => n.level === 'error' && n.text.includes('没有覆盖：方案.md')));

  writeFileSync(join(folder, '方案.md'), '旧稿\n');
  const desk2 = new ScriptedDesk({ answers: [Y('把写好的内容放回文件夹')] });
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
  assert.deepEqual(desk.cards.map((c) => c.title), ['拍板：写作简报', '拍板：两份大纲', '拍板：定稿大纲', '拍板：主笔产出', '拍板：复核结论', `把写好的内容放回文件夹 ${folder.split('/').at(-1)}？`]);
  assert.deepEqual(desk.cards[1].artifacts.map((a) => a.label), ['大纲 A', '大纲 B']);
  assert.ok(desk.cards[2].actions.includes('推翻评审：直接用大纲 A 原文'));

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
    Y('主笔产出'), Y('复核结论'), Y('把写好的内容放回文件夹'),
  ] });
  await drive(run, desk);
  assert.ok(desk.exhausted && run.done);
  assert.ok(desk.cards[0].actions.includes('我来改一下'));
  assert.deepEqual(run.nodes.write.attempts.map((a) => a.by), ['author', 'human']);
  assert.ok(desk.notices.some((n) => n.text === '编辑后的内容为空，已保留原来的版本'));
  // 复核拿到的成稿、最后放回文件夹的，都是你改过的那一版
  assert.match(readCalls(script)[1].prompt, /## 方案\.md\n# 年度方案\n\n我自己改的一句。/);
  assert.equal(readFileSync(join(folder, '方案.md'), 'utf8'), '# 年度方案\n\n我自己改的一句。\n');
  assert.ok(run.decisions.some((d) => d.stage === 'write' && d.action === 'edit' && d.note === '方案.md'));
});
