#!/usr/bin/env node
import { join, resolve, basename } from 'node:path';
import { killAll } from './agents.ts';
import * as g from './git.ts';
import { drive } from './stages.ts';
import { TerminalDesk } from './terminal-desk.ts';
import { HOME, STAGE_NAMES, listRuns, loadState, newRunId, saveState, type RunState } from './store.ts';
import { askMultiline, c } from './ui.ts';

const USAGE = `用法：
  paiban run <仓库路径> [需求]   新建一次运行（需求不写则交互输入）
  paiban resume [运行id]         继续某次运行（默认最近一次未完成的）
  paiban list                    列出所有运行

数据目录：${HOME}（可用 PAIBAN_HOME 覆盖）`;

async function cmdRun(repoArg: string | undefined, reqParts: string[]) {
  if (!repoArg) throw new Error(USAGE);
  const repo = await g.repoRoot(resolve(repoArg)).catch(() => { throw new Error(`不是 git 仓库：${repoArg}`); });
  const request = reqParts.join(' ').trim() || (await askMultiline('你想在这个仓库里做什么？'));
  if (!request) throw new Error('需求为空');
  const id = newRunId();
  const s: RunState = {
    id, repo, request,
    baseSha: await g.headSha(repo),
    baseBranch: await g.currentBranch(repo),
    branch: `paiban/${id}`,
    worktree: join(HOME, 'worktrees', `${basename(repo)}-${id}`),
    stage: 'brief',
    agents: { brief: 'claude', planA: 'claude', planB: 'codex', review: 'claude', exec: 'claude', verify: 'codex' },
    execAttempt: 0,
    verifyAttempt: 0,
    costUsd: 0,
    decisions: [],
  };
  await saveState(s);
  console.log(c.dim(`运行 ${id}　仓库 ${repo}　基线 ${s.baseBranch}@${s.baseSha.slice(0, 8)}`));
  await drive(s, new TerminalDesk());
}

async function cmdResume(id?: string) {
  const runs = await listRuns();
  const s = id ? await loadState(id) : runs.filter((r) => r.stage !== 'done').at(-1);
  if (!s) throw new Error('没有未完成的运行');
  console.log(c.dim(`继续运行 ${s.id}，当前阶段：${s.stage === 'done' ? '完成' : STAGE_NAMES[s.stage]}`));
  await drive(s, new TerminalDesk());
}

async function cmdList() {
  for (const r of await listRuns()) {
    const st = r.stage === 'done' ? c.green('完成') : STAGE_NAMES[r.stage];
    console.log(`${r.id}  ${st}  ${basename(r.repo)}  ${r.request.split('\n')[0].slice(0, 50)}`);
  }
}

process.on('SIGINT', () => {
  killAll();
  console.log(c.yellow('\n已中断。用 paiban resume 从当前阶段继续。'));
  process.exit(130);
});

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (cmd === 'run') await cmdRun(rest[0], rest.slice(1));
  else if (cmd === 'resume') await cmdResume(rest[0]);
  else if (cmd === 'list') await cmdList();
  else console.log(USAGE);
  process.exit(0);
} catch (e: any) {
  killAll();
  console.error(c.red(e?.message ?? String(e)));
  process.exit(1);
}
