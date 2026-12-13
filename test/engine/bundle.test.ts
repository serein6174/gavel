// 流程的导入导出：导出带上提示词文件；导入前能看到会执行的命令；不安全的路径和坏文件拒收；编号撞了不悄悄覆盖。
import './env.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { codePack } from '../../src/packs/code/index.ts';
import { USER_TEMPLATES } from '../../src/paths.ts';
import { exportBundle, importBundle, previewBundle, readBundle } from '../../src/template/bundle.ts';

test('导出自带的「写到测试通过」，导入前列出会执行的命令；导入成自己的模板', async () => {
  const text = await exportBundle('tested');
  const p = await previewBundle(text, codePack);
  assert.equal(p.id, 'tested');
  assert.ok(p.exists);
  assert.ok(p.check.ok);
  if (!p.check.ok) return;
  assert.equal(p.check.name, '写到测试通过');
  // 命令里的参数换成默认值给人看
  assert.deepEqual(p.check.commands, [{ stage: '运行测试', command: 'npm test' }]);
  await importBundle(text, 'tested-copy', codePack);
  assert.ok(existsSync(join(USER_TEMPLATES, 'tested-copy', 'template.yaml')));
  // 已经有了：不加覆盖就不动
  await assert.rejects(importBundle(text, 'tested-copy', codePack), /已有编号为 tested-copy/);
  await importBundle(text, 'tested-copy', codePack, true);
});

test('自己写的提示词文件跟着导出、导入', async () => {
  const dir = join(USER_TEMPLATES, 'with-prompt');
  mkdirSync(dir, { recursive: true });
  const yaml = readFileSync(join(import.meta.dirname, '..', '..', 'templates', 'quick', 'template.yaml'), 'utf8').replace('prompt: builtin:verify-from-request', 'prompt: prompts/my-verify.md');
  writeFileSync(join(dir, 'template.yaml'), yaml);
  mkdirSync(join(dir, 'prompts'), { recursive: true });
  writeFileSync(join(dir, 'prompts', 'my-verify.md'), '{{inputs}}\n请严格复核。');
  writeFileSync(join(dir, 'notes.bin'), 'x');
  const text = await exportBundle('with-prompt');
  assert.deepEqual(Object.keys(readBundle(text).files).sort(), ['prompts/my-verify.md', 'template.yaml']);
  await importBundle(text, 'with-prompt-2', codePack);
  assert.equal(readFileSync(join(USER_TEMPLATES, 'with-prompt-2', 'prompts', 'my-verify.md'), 'utf8'), '{{inputs}}\n请严格复核。');
});

test('坏文件和不安全的路径拒收；有问题的流程能预览出问题但不能导入', async () => {
  assert.throws(() => readBundle('不是 JSON'), /不是 Gavel 流程文件/);
  assert.throws(() => readBundle(JSON.stringify({ format: 'gavel-flow', version: 1, files: { 'a.md': '' } })), /没有 template\.yaml/);
  const base = { format: 'gavel-flow', version: 1, id: 'x', files: { 'template.yaml': 'gavel: 1' } as Record<string, string> };
  for (const bad of ['../evil.md', '/etc/evil.md', 'a/../../evil.md', 'evil.sh', 'C:/evil.md', 'a\\b.md']) {
    assert.throws(() => readBundle(JSON.stringify({ ...base, files: { ...base.files, [bad]: '' } })), /不允许的文件/, bad);
  }
  // 编号不合法时换成 imported，不拿来当目录名
  assert.equal(readBundle(JSON.stringify({ ...base, id: '../x' })).id, 'imported');
  const broken = JSON.stringify({ ...base, files: { 'template.yaml': 'gavel: 1\nname: 坏的\nroles: {}\nstages: []\n' } });
  const p = await previewBundle(broken, codePack);
  assert.equal(p.check.ok, false);
  await assert.rejects(importBundle(broken, 'broken', codePack), /有问题，不能导入/);
  await assert.rejects(importBundle(await exportBundle('quick'), '../escape', codePack), /编号只能用/);
});
