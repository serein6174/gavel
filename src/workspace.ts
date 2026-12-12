// 工作区：积木干活的那个可写、可回退的目录。引擎只认这个接口，不直接碰 git。
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { onKillAll } from './agents.ts';
import * as g from './git.ts';
import { collect, killTree, spawnShell } from './platform.ts';
import { HOME } from './store.ts';

// 正在跑的命令。按进程组杀，连同它们起的子进程
const commands = new Set<ChildProcess>();
onKillAll(() => { for (const c of commands) killTree(c); });

export interface WorkspaceRef {
  // git：仓库的一个工作区，交付是合并分支。folder：文件夹的一份副本，交付是把改动拷回去
  kind: 'git' | 'folder';
  // 仓库或文件夹本身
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
  // 相对起点改过、新加的文件（相对工作区的路径）
  changedFiles(): Promise<string[]>;
  // 交付那张卡片上的文字
  deliverCard(): Promise<{ title: string; summary: string; yes: string; no: string; done: string }>;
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
    // 单独一个进程组：超时或退出应用时连它起的子进程一起杀掉，不然 npm test 之类挂住了杀不干净
    const child = spawnShell(command, { cwd: this.ref.path, stdio: ['ignore', 'pipe', 'pipe'] });
    commands.add(child);
    return collect(child, timeoutMs, () => commands.delete(child));
  }
  describe() { return `工作区：${this.ref.path}（分支 ${this.ref.branch}）`; }
  cleanupHint() { return `可清理工作区：git worktree remove ${this.ref.path}`; }
  async changedFiles() {
    const out = await g.git(this.ref.path, '-c', 'core.quotepath=false', 'diff', '--name-only', '--diff-filter=AMR', this.ref.baseSha, 'HEAD');
    return out ? out.split('\n') : [];
  }
  async deliverCard() {
    return {
      title: `合并到仓库当前分支 ${await this.targetLabel()}？`,
      summary: `分支：${this.ref.branch}\n工作区：${this.ref.path}`,
      yes: `合并（${this.deliverHint()}）`,
      no: '先不合并，我自己处理',
      done: `已合并。${this.cleanupHint()}`,
    };
  }

  async deliver(message: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (!(await g.isClean(this.ref.repo))) {
      return { ok: false, reason: `仓库有未提交的改动，先处理后再手动合并：${this.deliverHint()}` };
    }
    await g.git(this.ref.repo, 'merge', '--no-ff', '-m', message, this.ref.branch);
    return { ok: true };
  }
}

// 文件夹工作区：在数据目录里放一份文件夹的副本，副本自己是个 git 仓库（用户看不到），
// 所以版本、差异、回退都和代码一样用；交付时把改过、新加的文件拷回原文件夹。
class FolderWorkspace extends GitWorkspace {
  // 副本在新建运行时就建好了
  async ensure() {
    if (!existsSync(this.ref.path)) throw new Error(`这次运行的工作副本不见了：${this.ref.path}`);
  }
  async targetLabel() { return this.ref.repo; }
  deliverHint() { return `拷回 ${this.ref.repo}`; }
  describe() { return `工作副本：${this.ref.path}`; }
  cleanupHint() { return `工作副本可以删掉：${this.ref.path}`; }
  async deliverCard() {
    const files = await this.changedFiles();
    return {
      title: `把写好的内容放回文件夹 ${basename(this.ref.repo)}？`,
      summary: `文件夹：${this.ref.repo}\n会写入 ${files.length} 个文件：${files.slice(0, 8).join('、')}${files.length > 8 ? ' 等' : ''}`,
      yes: '放回文件夹',
      no: '先不放回，我自己处理',
      done: `已放回 ${this.ref.repo}。${this.cleanupHint()}`,
    };
  }

  async deliver(): Promise<{ ok: true } | { ok: false; reason: string }> {
    const files = await this.changedFiles();
    // 文件夹里的同名文件在这期间被改过：不盖掉，让人先处理
    const clash: string[] = [];
    for (const f of files) {
      const target = join(this.ref.repo, f);
      if (!existsSync(target)) continue;
      const base = await g.git(this.ref.path, 'show', `${this.ref.baseSha}:${f}`).catch(() => null);
      const now = (await readFile(target, 'utf8')).trimEnd();
      if (base === null || now !== base) clash.push(f);
    }
    if (clash.length) return { ok: false, reason: `文件夹里这些文件在这次运行期间被改过或是新出现的，没有覆盖：${clash.join('、')}。稿子在 ${this.ref.path}，可以自己拷` };
    for (const f of files) {
      await mkdir(dirname(join(this.ref.repo, f)), { recursive: true });
      await copyFile(join(this.ref.path, f), join(this.ref.repo, f));
    }
    return { ok: true };
  }
}

export function openWorkspace(ref: WorkspaceRef): Workspace {
  return ref.kind === 'folder' ? new FolderWorkspace(ref) : new GitWorkspace(ref);
}

// 为一次运行准备文件夹的工作副本：把文件夹拷一份到数据目录，在副本里建一个只有我们自己用的 git 仓库
export async function createFolderWorkspace(folderArg: string, runId: string): Promise<WorkspaceRef> {
  const folder = resolve(folderArg);
  if (!existsSync(folder) || !(await stat(folder)).isDirectory()) throw new Error(`不是一个文件夹：${folderArg}`);
  const path = join(HOME, 'worktrees', `${basename(folder)}-${runId}`);
  // 版本库、依赖目录这类又大又用不上的不拷
  const skip = new Set(['.git', 'node_modules', '.DS_Store', '.venv', '__pycache__']);
  await cp(folder, path, { recursive: true, filter: (src) => !skip.has(basename(src)) });
  await g.git(path, 'init', '-q', '-b', 'main');
  await g.git(path, 'add', '-A');
  await g.git(path, '-c', 'user.name=gavel', '-c', 'user.email=gavel@localhost', 'commit', '-q', '--allow-empty', '--no-verify', '-m', '起点');
  return { kind: 'folder', repo: folder, baseSha: await g.headSha(path), baseBranch: '', branch: 'main', path };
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

// ── 新建工作区：文件夹还不存在、还不是仓库、还没有提交时，先看缺什么，问过人再补上 ──

export type WorkspaceCheck = { ok: true } | { ok: false; step: 'create' | 'init' | 'commit'; message: string };

const isDir = async (p: string) => (await stat(p).catch(() => null))?.isDirectory() ?? false;

// 这个地方能不能直接用；不能的话缺哪一步、要对用户说什么
export async function inspectWorkspace(pathArg: string, kind: 'git' | 'folder'): Promise<WorkspaceCheck> {
  const dir = resolve(pathArg);
  if (!(await isDir(dir))) {
    if (existsSync(dir)) throw new Error(`${dir} 是一个文件，不是文件夹`);
    return { ok: false, step: 'create', message: kind === 'git' ? `文件夹 ${dir} 还不存在。要新建它，并初始化成 git 仓库吗？` : `文件夹 ${dir} 还不存在，要新建吗？` };
  }
  if (kind === 'folder') return { ok: true };
  const root = await g.repoRoot(dir).catch(() => null);
  if (!root) {
    const n = (await readdir(dir)).filter((x) => x !== '.DS_Store').length;
    return {
      ok: false, step: 'init',
      message: `${dir} 还不是 git 仓库。Gavel 要在仓库里另开一个工作区干活，这样不会动你现有的文件。\n\n要在这里执行 git init${n ? `，并把现有的 ${n} 项内容做一次初始提交` : ''}吗？`,
    };
  }
  if (!(await g.headSha(root).catch(() => null))) {
    return { ok: false, step: 'commit', message: `仓库 ${root} 还没有任何提交，Gavel 需要一个起点。\n\n要把现有的内容做一次初始提交吗？` };
  }
  return { ok: true };
}

// 把缺的补上：建文件夹、git init、初始提交。调用前必须已经问过用户
export async function initWorkspace(pathArg: string, kind: 'git' | 'folder'): Promise<void> {
  const dir = resolve(pathArg);
  // 在这些地方做「全部提交」会把整个家目录卷进去，直接拒绝
  if (dir === resolve(homedir()) || dirname(dir) === dir) throw new Error(`不能把 ${dir} 整个当成工作区，请选一个具体的项目文件夹`);
  await mkdir(dir, { recursive: true });
  if (kind === 'folder') return;
  if (!(await g.repoRoot(dir).catch(() => null))) await g.git(dir, 'init', '-q', '-b', 'main');
  const root = await g.repoRoot(dir);
  if (await g.headSha(root).catch(() => null)) return;
  await g.git(root, 'add', '-A');
  // 用户配过 git 身份就用他的；没配过就用一个占位的，免得提交不了
  await g.git(root, 'commit', '-q', '--allow-empty', '--no-verify', '-m', '初始提交').catch(() =>
    g.git(root, '-c', 'user.name=gavel', '-c', 'user.email=gavel@localhost', 'commit', '-q', '--allow-empty', '--no-verify', '-m', '初始提交'));
}
