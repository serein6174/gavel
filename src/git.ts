import { withoutApiKeys } from './api-credentials.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec('git', args, { cwd, env: withoutApiKeys(), maxBuffer: 64 * 1024 * 1024 });
  return stdout.trimEnd();
}

export const headSha = (cwd: string) => git(cwd, 'rev-parse', 'HEAD');
export const currentBranch = (cwd: string) => git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
export const repoRoot = (cwd: string) => git(cwd, 'rev-parse', '--show-toplevel');
export const isClean = async (cwd: string) => (await git(cwd, 'status', '--porcelain')) === '';

export async function addWorktree(repo: string, path: string, branch: string, base: string) {
  await git(repo, 'worktree', 'add', '-b', branch, path, base);
}

export async function resetTo(wt: string, ref: string) {
  await git(wt, 'reset', '--hard', ref);
  await git(wt, 'clean', '-fd');
}

// 把工作区所有改动提交；没有改动返回 false
export async function commitAll(wt: string, msg: string): Promise<boolean> {
  await git(wt, 'add', '-A');
  if ((await git(wt, 'diff', '--cached', '--name-only')) === '') return false;
  await git(wt, '-c', 'user.name=gavel', '-c', 'user.email=gavel@localhost', 'commit', '-q', '--no-verify', '-m', msg);
  return true;
}

export const diffStat = (wt: string, base: string) => git(wt, 'diff', '--stat', base, 'HEAD');
export const diff = (wt: string, base: string) => git(wt, 'diff', base, 'HEAD');
