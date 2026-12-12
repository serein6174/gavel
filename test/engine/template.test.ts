import './env.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Pack } from '../../src/packs/types.ts';
import { BUILTIN_TEMPLATES } from '../../src/paths.ts';
import { loadTemplate } from '../../src/template/load.ts';
import { TemplateError } from '../../src/template/types.ts';
import { checkBindings, loopsOf, order, resolveRoles } from '../../src/template/validate.ts';

// 只含名字的领域包桩：校验只关心类型和提示词是否存在
const names = (xs: string[]) => Object.fromEntries(xs.map((x) => [x, '']));
const stubPack: Pack = {
  name: 'stub',
  types: Object.fromEntries(['text', 'brief', 'plan', 'scores', 'changeset', 'findings'].map((t) => [t, { label: t, file: `${t}.md`, view: 'markdown' as const }])),
  prompts: names(['brief-system', 'brief-finalize', 'plan-system', 'plan', 'judge-system', 'judge-merge', 'execute-system', 'execute', 'fix', 'verify-system', 'verify', 'execute-from-request', 'verify-from-request']),
  judge: { schema: () => ({}), render: () => '', final: () => '' },
};

const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'templates');
const DEFAULT = readFileSync(join(BUILTIN_TEMPLATES, 'default', 'template.yaml'), 'utf8');

// 在默认模板上改一处，写进临时目录
function variant(edit: (text: string) => string): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'gavel-test-tpl-')), 'bad');
  mkdirSync(dir);
  const out = edit(DEFAULT);
  assert.notEqual(out, DEFAULT, '夹具没有改到任何内容');
  writeFileSync(join(dir, 'template.yaml'), out);
  return dir;
}

const lineOfText = (dir: string, needle: string) => readFileSync(join(dir, 'template.yaml'), 'utf8').split('\n').findIndex((l) => l.includes(needle)) + 1;

async function issuesOf(dir: string) {
  try {
    await loadTemplate(dir, stubPack);
  } catch (e) {
    assert.ok(e instanceof TemplateError, String(e));
    return e.issues;
  }
  assert.fail('这份模板本应校验不过');
}

test('默认模板通过校验', async () => {
  const t = await loadTemplate(join(BUILTIN_TEMPLATES, 'default'), stubPack);
  assert.equal(t.id, 'default');
  assert.deepEqual(order(t).map((s) => s.id), ['brief', 'plan', 'review', 'exec', 'verify', 'merge']);
  assert.deepEqual(loopsOf(t, 'verify').map((l) => l.loop), ['fix']);
  assert.deepEqual(loopsOf(t, 'review'), []);
  assert.match(t.hash, /^[0-9a-f]{64}$/);
});

test('小改动模板通过校验', async () => {
  const t = await loadTemplate(join(BUILTIN_TEMPLATES, 'quick'), stubPack);
  assert.deepEqual(order(t).map((s) => s.id), ['exec', 'verify', 'merge']);
});

test('三规划者夹具通过校验', async () => {
  const t = await loadTemplate(join(FIXTURES, 'three-planners'), stubPack);
  assert.deepEqual(order(t).map((s) => s.id), ['plan', 'review', 'exec', 'verify', 'merge']);
});

const BAD: [string, (t: string) => string, string, string?][] = [
  ['引用不存在的积木', (t) => t.replace('candidates: plan', 'candidates: planx'), '引用了不存在的积木 planx', 'candidates: planx'],
  ['角色没定义', (t) => t.replace('roles: [judge]', 'roles: [judge2]'), '角色 judge2 没有定义', 'roles: [judge2]'],
  ['judge 输出类型和候选不一致', (t) => t.replace('prompt: builtin:judge-merge\n    output: { type: plan }', 'prompt: builtin:judge-merge\n    output: { type: brief }'), 'judge 的输出类型'],
  ['引用排在后面的积木', (t) => t.replace('inputs: [brief]\n    system: builtin:plan-system', 'inputs: [review]\n    system: builtin:plan-system'), '只能引用排在它前面的积木', 'inputs: [review]'],
  ['M2b 的 gate', (t) => t.replace('output: { type: brief }\n    gate: always', 'output: { type: brief }\n    gate: auto'), 'M2b 才支持', 'gate: auto'],
  ['M2b 的字段', (t) => t.replace('stages:\n', 'limits: { budget_usd: 20 }\n\nstages:\n'), 'M2b 才支持', 'limits:'],
  ['未知字段', (t) => t.replace('kind: chat', 'kind: chat\n    colour: red'), '未知字段 colour', 'colour: red'],
  ['编号重复', (t) => t.replace('- id: review', '- id: plan'), '编号 plan 重复了'],
  ['打回去向不在循环里', (t) => t.replace('to: exec }', 'to: plan }'), 'plan 不在这个循环里'],
  ['until 写法不对', (t) => t.replace('until: verify.passed', 'until: verify.ok'), 'until 写成'],
  ['提示词路径越界', (t) => t.replace('prompt: builtin:plan\n', 'prompt: ../secret.md\n'), '必须在模板目录里'],
  ['没有这个内置提示词', (t) => t.replace('prompt: builtin:plan\n', 'prompt: builtin:nope\n'), '没有内置提示词 nope'],
  ['两块 execute', (t) => t.replace('      - id: verify\n', '      - id: exec2\n        name: 再改\n        kind: execute\n        role: author\n        access: write\n        inputs: [exec]\n        prompt: builtin:execute\n        fix: builtin:fix\n        output: { type: changeset }\n        gate: always\n\n      - id: verify\n'), '目前只能有一块 execute'],
  ['别的积木冒充改动集', (t) => t.replace('system: builtin:brief-system\n    finalize: builtin:brief-finalize\n    output: { type: brief }', 'system: builtin:brief-system\n    finalize: builtin:brief-finalize\n    output: { type: changeset }'), '只有 execute 能产出 changeset'],
  ['多余的参数', (t) => t.replace('  request: { type: text, label: 需求 }\n', '  request: { type: text, label: 需求 }\n  extra: { type: text }\n'), '目前只支持 request 这一个参数'],
  ['deliver 不在最后', (t) => t.replace(/  - id: merge[\s\S]*$/, '').replace('  - id: plan\n', '  - id: merge\n    name: 合并\n    kind: deliver\n    inputs: [brief]\n    action: merge\n    gate: always\n\n  - id: plan\n'), 'deliver 只能放在最后'],
];

for (const [name, edit, expected, lineNeedle] of BAD) {
  test(`校验不过：${name}`, async () => {
    const dir = variant(edit);
    const issues = await issuesOf(dir);
    const hit = issues.find((i) => i.message.includes(expected));
    assert.ok(hit, `没有找到包含「${expected}」的问题，实际：${issues.map((i) => i.message).join(' | ')}`);
    if (lineNeedle) assert.equal(hit.line, lineOfText(dir, lineNeedle));
  });
}

test('校验不过：YAML 写法有误时指出行号', async () => {
  const dir = variant((t) => t.replace('  - id: plan\n', '  - id: plan\n   name: [没闭合\n'));
  const issues = await issuesOf(dir);
  assert.ok(issues[0].message.includes('YAML 写法有误'));
  assert.ok(issues[0].line! >= lineOfText(dir, '没闭合'));
});

test('找不到模板里引用的提示词文件', async () => {
  const dir = variant((t) => t.replace('prompt: builtin:plan\n', 'prompt: prompts/mine.md\n'));
  assert.ok((await issuesOf(dir))[0].message.includes('找不到提示词文件 prompts/mine.md'));
  mkdirSync(join(dir, 'prompts'));
  writeFileSync(join(dir, 'prompts', 'mine.md'), '一');
  const h1 = (await loadTemplate(dir, stubPack)).hash;
  writeFileSync(join(dir, 'prompts', 'mine.md'), '二');
  assert.notEqual((await loadTemplate(dir, stubPack)).hash, h1, '提示词文件变了，模板哈希也应该变');
});

test('角色绑定：prefer 只警告，require 报错，未知模型报错', async () => {
  const t = await loadTemplate(join(BUILTIN_TEMPLATES, 'default'), stubPack);
  assert.deepEqual(checkBindings(t, resolveRoles(t)), { errors: [], warnings: [] });
  const same = checkBindings(t, resolveRoles(t, { reviewer: 'claude' }));
  assert.deepEqual(same, { errors: [], warnings: ['注意：复核与主笔是同一个模型'] });

  const strict = await loadTemplate(variant((x) => x.replace('differ: [author, reviewer], by: model, level: prefer', 'differ: [author, reviewer], by: model, level: require')), stubPack);
  assert.deepEqual(checkBindings(strict, resolveRoles(strict, { reviewer: 'claude' })).errors, ['注意：复核与主笔是同一个模型']);

  assert.match(checkBindings(t, resolveRoles(t, { judge: 'gpt' })).errors[0], /未知的模型 gpt/);
  assert.match(checkBindings(t, { ...resolveRoles(t), nobody: 'claude' }).errors[0], /没有角色 nobody/);
});

test('提示词里用了这块积木没有的变量：加载时就拦住', async () => {
  // 桩领域包的提示词是空的，这里换成带变量的
  const pack: Pack = { ...stubPack, prompts: { ...stubPack.prompts, execute: '{{inputs}}\n{{input3}}', 'judge-merge': '{{candidates}}', 'execute-system': '你是{{who}}' } };
  const issues = await (async () => { try { await loadTemplate(join(BUILTIN_TEMPLATES, 'default'), pack); } catch (e) { return (e as TemplateError).issues; } return []; })();
  assert.equal(issues.length, 2);
  assert.match(issues[0].message, /execute-system 里用了 \{\{who\}\}，但 execute 的 system 里不能用变量/);
  assert.match(issues[1].message, /builtin:execute 里用了 \{\{input3\}\}/);
  assert.ok(issues[1].line);

  const dir = variant((t) => t.replace('prompt: builtin:execute\n', 'prompt: builtin:judge-merge\n'));
  const wrong = await (async () => { try { await loadTemplate(dir, pack); } catch (e) { return (e as TemplateError).issues; } return []; })();
  assert.ok(wrong.some((i) => /\{\{candidates\}\}/.test(i.message)));
});
