import './env.ts';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkEnv, loginCodex } from '../../electron/env.ts';
import { commands } from '../../src/agents.ts';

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
          if (fs.existsSync(state)) console.log('Logged in using ChatGPT');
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
  } finally {
    Object.assign(commands, previous);
    await rm(dir, { recursive: true, force: true });
  }
});
