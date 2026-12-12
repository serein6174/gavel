import './env.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGitWorkspace, openWorkspace } from '../../src/workspace.ts';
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
