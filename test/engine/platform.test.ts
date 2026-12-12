// 跨平台的那层：在 Mac 上能测的只有「找命令」的规则和这边的命令执行；Windows 的实际行为没有在真机上跑过。
import './env.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { isBatch, killTree, resolveOnWindows, spawnShell } from '../../src/platform.ts';

test('按 PATH 和 PATHEXT 找命令：优先 .exe，其次 .cmd；不带扩展名的同名文件不算', () => {
  const a = mkdtempSync(join(tmpdir(), 'gavel-test-path-'));
  const b = mkdtempSync(join(tmpdir(), 'gavel-test-path-'));
  writeFileSync(join(a, 'codex'), '给 sh 用的');
  writeFileSync(join(a, 'codex.CMD'), '');
  writeFileSync(join(b, 'claude.EXE'), '');
  writeFileSync(join(b, 'claude.CMD'), '');
  const env = { PATH: [a, b].join(delimiter), PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  assert.equal(resolveOnWindows('codex', env), join(a, 'codex.CMD'));
  assert.equal(resolveOnWindows('claude', env), join(b, 'claude.EXE'));
  assert.equal(resolveOnWindows('nothing', env), 'nothing');
  assert.equal(resolveOnWindows(join(b, 'claude.EXE'), env), join(b, 'claude.EXE'));
  assert.ok(isBatch('C:\\x\\codex.cmd') && isBatch('a.BAT') && !isBatch('claude.exe'));
});

test('起一条命令，并能连它起的子进程一起杀掉', async () => {
  const child = spawnShell('sleep 30 & sleep 30; echo 不该出现', { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout!.on('data', (d) => { out += d; });
  const closed = new Promise<void>((r) => child.on('close', () => r()));
  const t0 = Date.now();
  setTimeout(() => killTree(child), 200);
  await closed;
  assert.ok(Date.now() - t0 < 3000, '杀掉之后管道应该很快关闭，说明子进程也没了');
  assert.equal(out, '');
});
