import './env.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { codePack } from '../../src/packs/code/index.ts';
import { USER_TEMPLATES } from '../../src/paths.ts';
import { templateDir } from '../../src/template/load.ts';
import { checkTemplateText, copyTemplate, deleteTemplate, isBuiltin, readTemplateText, saveTemplate } from '../../src/template/manage.ts';

test('检查文本：通过时给出流程结构，不通过时给出带行号的问题', async () => {
  const text = await readTemplateText('tested');
  const ok = await checkTemplateText('tested', text, codePack);
  assert.ok(ok.ok);
  assert.equal(ok.name, '写到测试通过');
  const loop = ok.outline[0];
  assert.ok(loop.type === 'loop' && loop.max === 3 && loop.backTo === 'exec');
  assert.deepEqual(loop.children.map((c) => c.type === 'stage' && [c.name, c.kind, c.gate, c.models]), [['主笔', 'execute', 'auto', 1], ['运行测试', 'run', 'auto', 0], ['复核', 'verify', 'always', 1]]);
  assert.equal(loop.children[1].type === 'stage' && loop.children[1].note, '${params.test_command}');
  assert.deepEqual(ok.outline[1].type === 'stage' && [ok.outline[1].kind, ok.outline[1].human], ['deliver', true]);

  const bad = await checkTemplateText('tested', text.replace('role: reviewer', 'role: nobody'), codePack);
  assert.ok(!bad.ok);
  assert.match(bad.issues[0].message, /角色 nobody 没有定义/);
  assert.ok(bad.issues[0].line! > 10);
  const broken = await checkTemplateText(null, 'stages: [', codePack);
  assert.ok(!broken.ok && /YAML 写法有误/.test(broken.issues[0].message));
});

test('复制自带模板、改了存下来、再删掉', async () => {
  assert.ok(isBuiltin('quick'));
  await copyTemplate('quick', 'mine');
  assert.ok(!isBuiltin('mine'));
  await assert.rejects(copyTemplate('quick', 'mine'), /已存在名为 mine 的模板/);
  await assert.rejects(copyTemplate('quick', 'Bad Name'), /模板编号只能用小写字母/);

  const text = (await readTemplateText('mine')).replace('name: 小改动', 'name: 我的小改动');
  await saveTemplate('mine', text, codePack);
  assert.match(await readTemplateText('mine'), /name: 我的小改动/);
  await assert.rejects(saveTemplate('mine', text.replace('kind: execute', 'kind: nope'), codePack), /未知的积木类型 nope/);
  assert.match(await readTemplateText('mine'), /name: 我的小改动/, '存不过校验的内容不落盘');

  await deleteTemplate('mine');
  assert.equal(templateDir('mine'), null);
  await assert.rejects(deleteTemplate('quick'), /内置模板不可删除/);
  await assert.rejects(deleteTemplate('../x'), /模板编号只能用/);
});

test('自己的模板带着提示词文件时，检查能找到它们；存一份全新的模板', async () => {
  await copyTemplate('quick', 'with-prompt');
  mkdirSync(join(USER_TEMPLATES, 'with-prompt', 'prompts'));
  writeFileSync(join(USER_TEMPLATES, 'with-prompt', 'prompts', 'do.md'), '{{inputs}}\n照着做。');
  const text = (await readTemplateText('with-prompt')).replace('prompt: builtin:execute-from-request', 'prompt: prompts/do.md');
  assert.ok((await checkTemplateText('with-prompt', text, codePack)).ok);
  const missing = await checkTemplateText(null, text, codePack);
  assert.ok(!missing.ok && /找不到提示词文件 prompts\/do\.md/.test(missing.issues[0].message));

  await saveTemplate('brand-new', await readTemplateText('default'), codePack);
  assert.ok(existsSync(join(USER_TEMPLATES, 'brand-new', 'template.yaml')));
});
