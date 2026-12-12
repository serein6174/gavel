// 工作区：积木干活的那个可写、可回退的目录。引擎只认这个接口，不直接碰 git。
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { onKillAll } from './agents.ts';
import * as g from './git.ts';
import { HOME } from './store.ts';

// 正在跑的命令。按进程组杀，连同它们起的子进程
const commands = new Set<ChildProcess>();
function killGroup(child: ChildProcess) {
  try { process.kill(-child.pid!, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
}
onKillAll(() => { for (const c of commands) killGroup(c); });

export interface WorkspaceRef {
  kind: 'git';
  repo: string;
  baseSha: string;
  baseBranch: string;
  branch: string;
  path: string;
}

export interface Workspace {
  ref: WorkspaceRef;
  // 工作区不存在时创建
  ensure(): Promise<void>;
  head(): Promise<string>;
  isClean(): Promise<boolean>;
  // 回到某个版本，未跟踪的文件一并清掉
  resetTo(rev: string): Promise<void>;
  // 把所有改动存成一个版本；没有改动返回 null
  commit(message: string): Promise<string | null>;
  // 相对起点的全部改动
  diff(): Promise<string>;
  diffStat(): Promise<string>;
  // 交付：合并进仓库当前分支
  deliver(message: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  // 卡片上显示的「合并到哪」
  targetLabel(): Promise<string>;
  // 交付动作的说明，显示在按钮上
  deliverHint(): string;
  // 在工作区里执行一条命令，返回退出码和输出（标准输出和错误输出合在一起）。超时算失败，退出码 124
  exec(command: string, timeoutMs: number): Promise<{ code: number; output: string }>;
  // 只读的积木在哪看内容；要写、要跑命令的积木在哪干活
  sourcePath(): string;
  workPath(): string;
  // 给人看的一句话：工作区在哪
  describe(): string;
  // 交付之后给人看的收尾提示
  cleanupHint(): string;
}

class GitWorkspace implements Workspace {
  ref: WorkspaceRef;
  constructor(ref: WorkspaceRef) {
    this.ref = ref;
  }

  async ensure() {
    if (!existsSync(this.ref.path)) await g.addWorktree(this.ref.repo, this.ref.path, this.ref.branch, this.ref.baseSha);
  }
  head() { return g.headSha(this.ref.path); }
  isClean() { return g.isClean(this.ref.path); }
  resetTo(rev: string) { return g.resetTo(this.ref.path, rev); }
  async commit(message: string) {
    return (await g.commitAll(this.ref.path, message)) ? g.headSha(this.ref.path) : null;
  }
  diff() { return g.diff(this.ref.path, this.ref.baseSha); }
  diffStat() { return g.diffStat(this.ref.path, this.ref.baseSha); }
  targetLabel() { return g.currentBranch(this.ref.repo); }
  deliverHint() { return `git merge --no-ff ${this.ref.branch}`; }
  sourcePath() { return this.ref.repo; }
  workPath() { return this.ref.path; }
  exec(command: string, timeoutMs: number): Promise<{ code: number; output: string }> {
    return new Promise((resolve) => {
      // 单独一个进程组：超时或退出应用时连它起的子进程一起杀掉，不然 npm test 之类挂住了杀不干净
      const child = spawn('sh', ['-c', command], { cwd: this.ref.path, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      commands.add(child);
      let output = '';
      // 输出太长只留末尾，够看失败原因就行
      const add = (d: Buffer) => { output = (output + d.toString()).slice(-200_000); };
      child.stdout.on('data', add);
      child.stderr.on('data', add);
      let done = false;
      const finish = (r: { code: number; output: string }) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        commands.delete(child);
        resolve(r);
      };
      // 到时间就杀并立刻返回，不等输出管道关闭（孙进程可能还握着）
      const timer = setTimeout(() => {
        killGroup(child);
        finish({ code: 124, output: `${output}\n（超过 ${Math.round(timeoutMs / 1000)} 秒，已终止）` });
      }, timeoutMs);
      child.on('error', (e) => finish({ code: 127, output: `${output}\n${e.message}` }));
      child.on('close', (code, signal) => finish({ code: code ?? (signal ? 137 : 1), output }));
    });
  }
  describe() { return `工作区：${this.ref.path}（分支 ${this.ref.branch}）`; }
  cleanupHint() { return `可清理工作区：git worktree remove ${this.ref.path}`; }

  async deliver(message: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (!(await g.isClean(this.ref.repo))) {
      return { ok: false, reason: `仓库有未提交的改动，先处理后再手动合并：${this.deliverHint()}` };
    }
    await g.git(this.ref.repo, 'merge', '--no-ff', '-m', message, this.ref.branch);
    return { ok: true };
  }
}

export function openWorkspace(ref: WorkspaceRef): Workspace {
  return new GitWorkspace(ref);
}

// 为一次运行准备 git 工作区的描述（真正创建目录在第一次要写的时候）
export async function createGitWorkspace(repoArg: string, runId: string): Promise<WorkspaceRef> {
  const repo = await g.repoRoot(resolve(repoArg)).catch(() => { throw new Error(`不是 git 仓库：${repoArg}`); });
  return {
    kind: 'git',
    repo,
    baseSha: await g.headSha(repo).catch(() => { throw new Error('仓库还没有任何提交'); }),
    baseBranch: await g.currentBranch(repo),
    branch: `gavel/${runId}`,
    path: join(HOME, 'worktrees', `${basename(repo)}-${runId}`),
  };
}
