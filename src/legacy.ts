// 把旧版（写死五阶段时期）的运行转换成按模板驱动的新格式。旧流程和默认模板是同一套五步，所以能一一对应。
// 只读旧文件、不删不改；原来的状态文件另存为 state.v1.json。
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as g from './git.ts';
import { codePack } from './packs/code/index.ts';
import { BUILTIN_TEMPLATES } from './paths.ts';
import { attemptDir, beginAttempt, finalize, finishAttempt, newRun, nodeOf, templateDirOf, type RunV2 } from './state.ts';
import { runDir } from './store.ts';
import { loadTemplate } from './template/load.ts';

const OLD_STAGES = ['brief', 'plan', 'review', 'exec', 'verify'] as const;
type OldStage = (typeof OLD_STAGES)[number];

// 旧的「阶段 → 模型」对应到默认模板的角色
export const LEGACY_ROLES: Record<string, string> = { brief: 'ideator', planA: 'planner_a', planB: 'planner_b', review: 'judge', exec: 'author', verify: 'reviewer' };

export function legacyRoles(agents: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(agents).filter(([k]) => k in LEGACY_ROLES).map(([k, v]) => [LEGACY_ROLES[k], v]));
}

// 每个旧阶段的产出文件 → 新格式里的输出名
const FILES: Record<OldStage, Record<string, string>> = {
  brief: { main: 'brief.md' },
  plan: { A: 'plan-A.md', B: 'plan-B.md' },
  review: { main: 'plan-final.md', report: 'review.md', scores: 'review.json' },
  exec: { main: 'diff.patch', log: 'exec-log.md' },
  verify: { main: 'verify.json', report: 'verify.md' },
};

export async function convertLegacy(id: string, old: any): Promise<RunV2> {
  try {
    return await convert(id, old);
  } catch (e: any) {
    // 转到一半出错：把已经写出的新目录清掉，旧文件原样留着
    await rm(join(runDir(id), 'stages'), { recursive: true, force: true });
    await rm(templateDirOf(id), { recursive: true, force: true });
    await rm(join(runDir(id), 'events.jsonl'), { force: true });
    throw new Error(`运行 ${id} 是旧版格式，转换失败：${e?.message ?? e}`);
  }
}

async function convert(id: string, old: any): Promise<RunV2> {
  if (!old || typeof old.repo !== 'string' || typeof old.request !== 'string' || !old.agents || !(OLD_STAGES as readonly string[]).concat('done').includes(old.stage)) {
    throw new Error('状态文件不完整');
  }
  const dir = runDir(id);
  await cp(join(BUILTIN_TEMPLATES, 'default'), templateDirOf(id), { recursive: true });
  const t = await loadTemplate(templateDirOf(id), codePack);
  const run = newRun({
    id,
    params: { request: old.request },
    workspace: { kind: 'git', repo: old.repo, baseSha: old.baseSha, baseBranch: old.baseBranch, branch: old.branch, path: old.worktree },
    templateId: 'default',
    templateHash: t.hash,
    roles: { ...Object.fromEntries(Object.entries(t.roles).map(([k, v]) => [k, v.default])), ...legacyRoles(old.agents) },
  }, t);
  run.costUsd = old.costUsd ?? 0;
  run.decisions = old.decisions ?? [];

  const oldDir = (st: OldStage) => join(dir, `${OLD_STAGES.indexOf(st) + 1}-${st}`);
  const reached = old.stage === 'done' ? OLD_STAGES.length : OLD_STAGES.indexOf(old.stage);
  const verifyDone = existsSync(join(oldDir('verify'), '.done'));

  // 会话、待修复问题、循环轮次要先放好：它们算在输入指纹里
  nodeOf(run, 'brief').session = old.briefSession;
  nodeOf(run, 'exec').session = old.execSession;
  nodeOf(run, 'exec').feedback = old.fixIssues;
  nodeOf(run, 'plan').feedback = old.planFeedback;
  nodeOf(run, 'review').feedback = old.reviewFeedback;
  // 主笔还没跑完、也没有待修复问题：下一次是从基线重新来，轮次从 1 算起
  const freshExec = !existsSync(join(oldDir('exec'), '.done')) && !old.fixIssues;
  run.loops.fix = { iter: freshExec ? 1 : Math.max(1, (old.verifyAttempt ?? 0) + (verifyDone ? 0 : 1)) };
  if (old.reviewMap && !old.planRejected) nodeOf(run, 'review').data.map = old.reviewMap;
  if (existsSync(join(oldDir('brief'), 'chat.md'))) {
    await mkdir(join(dir, 'stages', 'brief'), { recursive: true });
    await copyFile(join(oldDir('brief'), 'chat.md'), join(dir, 'stages', 'brief', 'chat.md'));
  }

  for (const [i, st] of OLD_STAGES.entries()) {
    // 没跑完的阶段保持未开始，续跑时从它重来（和旧引擎的续跑行为一致）
    if (!existsSync(join(oldDir(st), '.done'))) {
      // 主笔等着修复问题时，之前几轮的执行日志要带过来，新的一轮接着往下写
      const log = join(oldDir('exec'), 'exec-log.md');
      if (st === 'exec' && existsSync(log)) {
        const a = await beginAttempt(run, t, 'exec', 'legacy');
        const to = join(attemptDir(id, 'exec', a.n), 'exec-log.md');
        await copyFile(log, to);
        await finishAttempt(run, 'exec', a.n, { log: to });
        a.key = 'legacy';
      }
      break;
    }
    const a = await beginAttempt(run, t, st, 'legacy');
    const outputs: Record<string, string | { file: string; hash: string }> = {};
    for (const [name, file] of Object.entries(FILES[st])) {
      const from = join(oldDir(st), file);
      if (!existsSync(from)) continue;
      // 被否掉的方案不进定稿
      if (st === 'plan' && old.planRejected === name) continue;
      const to = join(attemptDir(id, st, a.n), file);
      await copyFile(from, to);
      outputs[name] = to;
    }
    if (st === 'exec') {
      // 改动集的哈希是工作区的版本号
      const head = existsSync(old.worktree) ? await g.headSha(old.worktree) : 'legacy';
      outputs.main = { file: outputs.main as string, hash: head };
    }
    await finishAttempt(run, st, a.n, outputs);
    // 已经走过去的阶段算定稿；正停在它的决策卡上的，只差拍板
    if (i < reached) finalize(run, st, a.n);
    else break;
  }

  if (old.stage === 'done') {
    nodeOf(run, 'verify').data.passed = true;
    if (run.decisions.some((d) => d.action === 'merged' || d.action === 'finish')) {
      const a = await beginAttempt(run, t, 'merge', 'legacy');
      const file = join(attemptDir(id, 'merge', a.n), 'deliver.json');
      await writeFile(file, JSON.stringify({ action: 'merge' }));
      await finishAttempt(run, 'merge', a.n, { main: file });
      finalize(run, 'merge', a.n);
      run.done = true;
    }
  }

  await writeFile(join(dir, 'state.v1.json'), await readFile(join(dir, 'state.json'), 'utf8'));
  return run;
}
