import { basename, join, resolve } from 'node:path';
import * as g from './git.ts';
import { DEFAULT_AGENTS, type AgentAssign } from './settings.ts';
import { HOME, newRunId, saveState, type RunState } from './store.ts';

export async function createRun(repoArg: string, request: string, agents: AgentAssign = DEFAULT_AGENTS): Promise<RunState> {
  const repo = await g.repoRoot(resolve(repoArg)).catch(() => { throw new Error(`不是 git 仓库：${repoArg}`); });
  if (!request.trim()) throw new Error('需求为空');
  const id = newRunId();
  const s: RunState = {
    id, repo, request,
    baseSha: await g.headSha(repo).catch(() => { throw new Error('仓库还没有任何提交'); }),
    baseBranch: await g.currentBranch(repo),
    branch: `paiban/${id}`,
    worktree: join(HOME, 'worktrees', `${basename(repo)}-${id}`),
    stage: 'brief',
    agents: { ...agents },
    execAttempt: 0,
    verifyAttempt: 0,
    costUsd: 0,
    decisions: [],
  };
  await saveState(s);
  return s;
}
