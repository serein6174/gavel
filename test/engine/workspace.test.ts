import './env.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGitWorkspace, initWorkspace, inspectWorkspace, openWorkspace } from '../../src/workspace.ts';
import { homedir } from 'node:os';
import { makeRepo } from './helpers.ts';

test('创建、提交、回退', async () => {
  const repo = makeRepo();
  const ref = await createGitWorkspace(repo, 'r1');
  assert.equal(ref.branch, 'gavel/r1');
  assert.equal(ref.baseBranch, 'main');
  const ws = openWorkspace(ref);
  assert.ok(!existsSync(ref.path));
  await ws.ensure();
  await ws.ensure();
  assert.equal(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ref.path }).toString().trim(), 'gavel/r1');

  assert.equal(await ws.commit('空提交'), null);
  writeFileSync(join(ref.path, 'a.txt'), '一\n');
  assert.equal(await ws.isClean(), false);
  const sha = await ws.commit('加 a');
  assert.match(sha!, /^[0-9a-f]{40}$/);
  assert.equal(await ws.head(), sha);
  assert.match(await ws.diff(), /\+一/);
  assert.match(await ws.diffStat(), /a\.txt/);

  writeFileSync(join(ref.path, 'untracked.txt'), 'x');
  await ws.resetTo(ref.baseSha);
  assert.equal(await ws.isClean(), true);
  assert.ok(!existsSync(join(ref.path, 'a.txt')) && !existsSync(join(ref.path, 'untracked.txt')));
});

test('交付：仓库不干净时拒绝，干净时合并', async () => {
  const repo = makeRepo();
  const ws = openWorkspace(await createGitWorkspace(repo, 'r2'));
  await ws.ensure();
  writeFileSync(join(ws.ref.path, 'a.txt'), '一\n');
  await ws.commit('加 a');
  assert.equal(await ws.targetLabel(), 'main');

  writeFileSync(join(repo, 'dirty.txt'), 'x');
  const no = await ws.deliver('合并');
  assert.ok(!no.ok && no.reason.includes('未提交的改动'));
  assert.ok(!existsSync(join(repo, 'a.txt')));

  execFileSync('git', ['clean', '-fd'], { cwd: repo });
  assert.deepEqual(await ws.deliver('合并'), { ok: true });
  assert.ok(existsSync(join(repo, 'a.txt')));
});

test('不是仓库、没有提交时给出中文错误', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gavel-test-plain-'));
  await assert.rejects(createGitWorkspace(dir, 'r3'), /不是 git 仓库/);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  await assert.rejects(createGitWorkspace(dir, 'r3'), /还没有任何提交/);
});

test('新建工作区：文件夹不存在、不是仓库、没有提交，各缺什么说清楚；补上之后就能用', async () => {
  const base = mkdtempSync(join(tmpdir(), 'gavel-test-new-'));

  // 文件夹还不存在
  const fresh = join(base, 'fresh', 'project');
  const a = await inspectWorkspace(fresh, 'git');
  assert.ok(!a.ok && a.step === 'create' && a.message.includes('还不存在'));
  await initWorkspace(fresh, 'git');
  assert.deepEqual(await inspectWorkspace(fresh, 'git'), { ok: true });
  assert.equal((await createGitWorkspace(fresh, 'n1')).baseBranch, 'main');

  // 有文件但不是仓库：初始化并把现有内容做成第一次提交，文件原样还在
  const plain = join(base, 'plain');
  execFileSync('mkdir', ['-p', join(plain, 'src')]);
  writeFileSync(join(plain, 'src', 'a.js'), '1\n');
  writeFileSync(join(plain, 'README.md'), '# 已有的\n');
  const b = await inspectWorkspace(plain, 'git');
  assert.ok(!b.ok && b.step === 'init' && b.message.includes('现有的 2 项内容'));
  await initWorkspace(plain, 'git');
  assert.equal(execFileSync('git', ['ls-files'], { cwd: plain }).toString().trim(), 'README.md\nsrc/a.js');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: plain }).toString(), '');
  assert.deepEqual(await inspectWorkspace(plain, 'git'), { ok: true });

  // 是仓库但没有提交
  const empty = join(base, 'empty');
  execFileSync('mkdir', ['-p', empty]);
  execFileSync('git', ['init', '-q'], { cwd: empty });
  const c = await inspectWorkspace(empty, 'git');
  assert.ok(!c.ok && c.step === 'commit');
  await initWorkspace(empty, 'git');
  assert.deepEqual(await inspectWorkspace(empty, 'git'), { ok: true });

  // 写文档只要文件夹存在
  const docs = join(base, 'docs');
  const d = await inspectWorkspace(docs, 'folder');
  assert.ok(!d.ok && d.step === 'create');
  await initWorkspace(docs, 'folder');
  assert.deepEqual(await inspectWorkspace(docs, 'folder'), { ok: true });
  assert.ok(!existsSync(join(docs, '.git')), '写文档的文件夹不需要是仓库');

  // 已经是仓库的不动；家目录不许整个当工作区；路径是文件要说清楚
  const repo = makeRepo();
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).toString();
  await initWorkspace(repo, 'git');
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).toString(), head);
  await assert.rejects(initWorkspace(homedir(), 'git'), /不能把 .* 整个当成工作区/);
  await assert.rejects(inspectWorkspace(join(plain, 'README.md'), 'git'), /是一个文件，不是文件夹/);
});
