import './env.ts';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkEnv, loginCodex } from '../../electron/env.ts';
import { commands } from '../../src/agents.ts';
import { runSandboxed, sandboxAvailable } from '../../src/sandbox.ts';

test('通过同一个 CLI 检测版本、启动登录并重新读取认证状态', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gavel codex '));
  const windows = process.platform === 'win32';
  const cli = join(dir, windows ? 'codex.cmd' : 'codex');
  const fixture = join(dir, 'fake-codex.cjs');
  const previous = { ...commands };
  try {
    await writeFile(fixture, `
      const fs = require('node:fs');
      const path = require('node:path');
      const state = path.join(__dirname, 'signed-in');
      switch (process.argv.slice(2).join(' ')) {
        case '--version': console.log('codex-cli fixture'); break;
        case 'login': fs.writeFileSync(state, ''); break;
        case 'login status':
          if (process.env.FAKE_CODEX_OLD) console.error("error: unrecognized subcommand 'status'");
          else if (fs.existsSync(state)) console.log('Logged in using ChatGPT');
          else { console.error('Not logged in'); process.exitCode = 1; }
          break;
        default: process.exitCode = 2;
      }
    `);
    await writeFile(cli, windows
      ? [
        '@echo off',
        'if "%~1"=="--version" (echo codex-cli fixture & exit /b 0)',
        'if not "%~1"=="login" exit /b 2',
        'if "%~2"=="" (type nul > "%~dp0signed-in" & exit /b 0)',
        'if exist "%~dp0signed-in" (echo Logged in using ChatGPT & exit /b 0)',
        'echo Not logged in 1>&2',
        'exit /b 1',
        '',
      ].join('\r\n')
      : `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, { mode: 0o755 });
    Object.assign(commands, { codex: cli, claude: join(dir, 'missing-claude'), gemini: join(dir, 'missing-gemini') });

    const before = (await checkEnv(false)).find(({ agent }) => agent === 'codex');
    assert.equal(before?.version, 'codex-cli fixture', before?.error);
    assert.equal(before?.error, 'Not logged in');
    assert.equal(await loginCodex(), undefined);
    const after = (await checkEnv(false)).find(({ agent }) => agent === 'codex');
    assert.equal(after?.error, undefined);
    assert.equal(after?.loginStatus, 'Logged in using ChatGPT');
    // 老版本没有 login status：不当成不可用，只说确认不了
    if (!windows) {
      process.env.FAKE_CODEX_OLD = '1';
      try {
        const old = (await checkEnv(false)).find(({ agent }) => agent === 'codex');
        assert.equal(old?.error, undefined);
        assert.match(old?.loginStatus ?? '', /无法确认登录状态/);
      } finally { delete process.env.FAKE_CODEX_OLD; }
    }
  } finally {
    Object.assign(commands, previous);
    await rm(dir, { recursive: true, force: true });
  }
});

test('Windows 使用工作目录中的真实启动结果判断 Codex 沙箱是否可用', { skip: process.platform !== 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gavel sandbox '));
  const cli = join(dir, 'codex.cmd');
  const previous = commands.codex;
  try {
    await writeFile(cli, [
      '@echo off',
      'if not "%~1"=="sandbox" exit /b 2',
      'if not "%~2"=="--include-managed-config" exit /b 3',
      'if not "%~3"=="--permission-profile" exit /b 4',
      'if not "%~4"==":workspace" exit /b 5',
      'if not "%~6"=="powershell.exe" exit /b 6',
      'if not exist ready.txt exit /b 7',
      'shift',
      'shift',
      'powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand %~9',
      'exit /b %errorlevel%',
    ].join('\r\n'));
    commands.codex = cli;
    assert.equal(await sandboxAvailable(dir), false);
    await writeFile(join(dir, 'ready.txt'), '');
    assert.equal(await sandboxAvailable(dir), true);
    const result = await runSandboxed(dir, "Write-Output '工作目录'; exit 9", 10_000);
    assert.equal(result.code, 9);
    assert.match(result.output, /工作目录/);
  } finally {
    commands.codex = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
