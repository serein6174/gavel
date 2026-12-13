import './env.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { fillRoles, type ModelChoice } from '../../electron/model-choice.ts';
import { modelInfo, registerApiModels } from '../../src/models.ts';
import { codePack } from '../../src/packs/code/index.ts';
import { BUILTIN_TEMPLATES } from '../../src/paths.ts';
import { loadTemplate } from '../../src/template/load.ts';
import { resolveRoles } from '../../src/template/validate.ts';

const choice = (name: string, tools: boolean, available: boolean): ModelChoice => ({ name, tools, available });

test('流程默认的 claude 用不了：换成能用的，尽量避开约束冲突；自己选的不动', async () => {
  registerApiModels([{ name: 'deepseek', baseUrl: 'https://x/v1', model: 'deepseek-chat', keyEnv: 'K' }]);
  const t = await loadTemplate(join(BUILTIN_TEMPLATES, 'default'), codePack);
  const choices = [choice('claude', true, false), choice('codex', true, true), choice('gemini', true, false), choice('deepseek', false, true)];
  const { roles, replaced } = await fillRoles(t, resolveRoles(t), [], choices);
  // 规划 B、复核本来就是 codex；规划 A、主笔换成 deepseek，避开「同一个模型」的提醒
  assert.equal(roles.planner_b, 'codex');
  assert.equal(roles.reviewer, 'codex');
  assert.equal(roles.planner_a, 'deepseek');
  assert.equal(roles.author, 'deepseek');
  assert.ok(Object.values(roles).every((m) => m === '' || m === 'codex' || m === 'deepseek'));
  assert.deepEqual(replaced.map((x) => x.role).sort(), ['author', 'ideator', 'judge', 'planner_a']);
  // 不启用的可选角色不补
  assert.equal(roles.fixer, '');

  const kept = await fillRoles(t, resolveRoles(t, { author: 'claude' }), ['author'], choices);
  assert.equal(kept.roles.author, 'claude');
  // 什么都用不了：原样返回，界面上提示去接入
  const none = await fillRoles(t, resolveRoles(t), [], choices.map((c) => ({ ...c, available: false })));
  assert.equal(none.replaced.length, 0);
});

test('「命令行/模型」写法都认：文档列出的和没列出的都交给命令行验证', () => {
  assert.equal(modelInfo('claude/opus')?.model, 'opus');
  assert.equal(modelInfo('claude/opus[1m]')?.cli, 'claude');
  assert.equal(modelInfo('gemini/gemini-2.5-pro')?.vendor, 'google');
  assert.equal(modelInfo('codex/gpt-x')?.cli, 'codex');
  assert.equal(modelInfo('nope/x'), undefined);
});
