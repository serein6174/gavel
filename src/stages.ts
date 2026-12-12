// 五个阶段：每个阶段先让模型干活（产出写进阶段目录并打 .done 标记），再弹决策卡由用户拍板。
// 中断后续跑时，已打标记的阶段直接进入拍板，不重复调用模型。
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, rm, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { callAgent, type AgentCall, type AgentKind, type Access } from './agents.ts';
import * as g from './git.ts';
import * as P from './prompts.ts';
import { STAGES, STAGE_NAMES, stageDir, saveState, type RunState, type StageId } from './store.ts';
import { askMultiline, c, choose, editFile, page, progress, title, type Option } from './ui.ts';

type Next = StageId | 'done';

const MAX_VERIFY_LOOPS = 3;

const dirOf = async (s: RunState, st: StageId) => {
  const d = stageDir(s, st);
  await mkdir(d, { recursive: true });
  return d;
};
const read = (p: string) => readFile(p, 'utf8');
const isDone = (s: RunState, st: StageId) => existsSync(join(stageDir(s, st), '.done'));
const markDone = (s: RunState, st: StageId) => writeFile(join(stageDir(s, st), '.done'), new Date().toISOString());

// 让某阶段及其后的阶段全部作废，下次进入时重跑
export async function clearFrom(s: RunState, st: StageId) {
  for (const x of STAGES.slice(STAGES.indexOf(st))) await rm(join(stageDir(s, x), '.done'), { force: true });
}

async function decide(s: RunState, stage: StageId, action: string, note?: string) {
  s.decisions.push({ at: new Date().toISOString(), stage, action, note });
  await saveState(s);
}

async function run(s: RunState, stage: StageId, label: string, call: Omit<AgentCall, 'logFile' | 'onEvent'>) {
  const d = await dirOf(s, stage);
  console.log(c.dim(`  → ${label}：${call.agent}${call.resume ? '（续接会话）' : ''}`));
  const r = await callAgent({ ...call, logFile: join(d, `${label}.jsonl`), onEvent: progress(label) });
  s.costUsd += r.costUsd ?? 0;
  await saveState(s);
  return r;
}

const BACK: Option = { key: 'b', label: '回退到前面某一步' };

async function chooseBack(s: RunState, cur: StageId): Promise<StageId | undefined> {
  const prev = STAGES.slice(0, STAGES.indexOf(cur));
  if (!prev.length) return undefined;
  const k = await choose('回退到哪一步？（该步及之后的产出会重跑）', [
    ...prev.map((p, i) => ({ key: String(i + 1), label: STAGE_NAMES[p] })),
    { key: 'x', label: '取消' },
  ]);
  if (k === 'x') return undefined;
  const to = prev[Number(k) - 1];
  await decide(s, cur, 'back', to);
  await clearFrom(s, to);
  s.fixIssues = undefined;
  return to;
}

// ── 01 创意 ───────────────────────────────────────────
async function brief(s: RunState): Promise<Next> {
  const d = await dirOf(s, 'brief');
  const briefFile = join(d, 'brief.md');
  title(`${STAGE_NAMES.brief}　我 + 1 个模型：一起发散、定方向`);

  if (!isDone(s, 'brief')) {
    const chat = (who: string, text: string) => appendFile(join(d, 'chat.md'), `\n## ${who}\n\n${text}\n`);
    let msg: string | undefined = s.briefSession ? undefined : s.request;
    if (msg) await chat('我', msg);
    else console.log(c.dim('（继续之前的对话）'));
    for (;;) {
      if (msg) {
        const r = await run(s, 'brief', 'chat', { agent: s.agents.brief, cwd: s.repo, access: 'read', system: P.BRIEF_SYSTEM, prompt: msg, resume: s.briefSession });
        s.briefSession = r.sessionId;
        await saveState(s);
        await chat('模型', r.text);
        console.log('\n' + r.text + '\n');
      }
      msg = await askMultiline('你的回复（输入 /定 生成方向简报）');
      if (msg.trim() === '/定') break;
      if (!msg.trim()) { msg = undefined; continue; }
      await chat('我', msg);
    }
    const r = await run(s, 'brief', 'finalize', { agent: s.agents.brief, cwd: s.repo, access: 'none', prompt: P.BRIEF_FINALIZE, schema: P.briefSchema, resume: s.briefSession });
    await writeFile(briefFile, P.renderBrief(r.structured));
    await markDone(s, 'brief');
  }

  for (;;) {
    console.log('\n' + (await read(briefFile)));
    const k = await choose('拍板：方向简报', [
      { key: 'y', label: '通过，进入规划' },
      { key: 'e', label: '直接编辑简报' },
      { key: 'c', label: '回去继续聊，再重新生成' },
    ]);
    if (k === 'y') { await decide(s, 'brief', 'approve'); return 'plan'; }
    if (k === 'e') { editFile(briefFile); await decide(s, 'brief', 'edit'); continue; }
    await decide(s, 'brief', 'continue-chat');
    await clearFrom(s, 'brief');
    return 'brief';
  }
}

// ── 02 规划 ───────────────────────────────────────────
async function plan(s: RunState): Promise<Next> {
  const d = await dirOf(s, 'plan');
  title(`${STAGE_NAMES.plan}　2 个模型：各自独立出方案`);
  const fa = join(d, 'plan-A.md');
  const fb = join(d, 'plan-B.md');

  if (!isDone(s, 'plan')) {
    const b = await read(join(stageDir(s, 'brief'), 'brief.md'));
    const prompt = P.planPrompt(b, s.planFeedback);
    // 两份方案并行、互不可见
    const [ra, rb] = await Promise.all([
      run(s, 'plan', 'A', { agent: s.agents.planA, cwd: s.repo, access: 'read', system: P.PLAN_SYSTEM, prompt }),
      run(s, 'plan', 'B', { agent: s.agents.planB, cwd: s.repo, access: 'read', system: P.PLAN_SYSTEM, prompt }),
    ]);
    await writeFile(fa, ra.text);
    await writeFile(fb, rb.text);
    s.planRejected = undefined;
    s.planFeedback = undefined;
    await saveState(s);
    await markDone(s, 'plan');
  }

  for (;;) {
    console.log(`\n方案 A（${s.agents.planA}）：${fa}\n方案 B（${s.agents.planB}）：${fb}`);
    const k = await choose('拍板：两份方案', [
      { key: 'y', label: '都送去评审' },
      { key: 'va', label: '查看方案 A' },
      { key: 'vb', label: '查看方案 B' },
      { key: 'na', label: '否掉 A，只留 B' },
      { key: 'nb', label: '否掉 B，只留 A' },
      { key: 'r', label: '附意见，两份都重出' },
      BACK,
    ]);
    if (k === 'va') { page(fa); continue; }
    if (k === 'vb') { page(fb); continue; }
    if (k === 'y' || k === 'na' || k === 'nb') {
      s.planRejected = k === 'na' ? 'A' : k === 'nb' ? 'B' : undefined;
      await decide(s, 'plan', k === 'y' ? 'approve' : `reject-${s.planRejected}`);
      await clearFrom(s, 'review');
      return 'review';
    }
    if (k === 'r') {
      s.planFeedback = await askMultiline('给两位规划者的意见');
      await decide(s, 'plan', 'redo', s.planFeedback);
      await clearFrom(s, 'plan');
      return 'plan';
    }
    const to = await chooseBack(s, 'plan');
    if (to) return to;
  }
}

// ── 03 评审 ───────────────────────────────────────────
async function review(s: RunState): Promise<Next> {
  const d = await dirOf(s, 'review');
  title(`${STAGE_NAMES.review}　1 个模型：评价两份方案，选取并汇总`);
  const finalFile = join(d, 'plan-final.md');
  const reviewMd = join(d, 'review.md');
  const pd = stageDir(s, 'plan');
  const planOf = (x: 'A' | 'B') => read(join(pd, `plan-${x}.md`));

  if (!isDone(s, 'review')) {
    if (s.planRejected) {
      // 只剩一份方案，不需要比较，直接作为定稿候选
      const keep = s.planRejected === 'A' ? 'B' : 'A';
      await writeFile(finalFile, await planOf(keep));
      await writeFile(reviewMd, `# 评审跳过\n\n方案 ${s.planRejected} 已被否掉，直接采用方案 ${keep}。\n`);
    } else {
      // 匿名 + 随机顺序，防止位置偏好
      s.reviewMap = Math.random() < 0.5 ? { 甲: 'A', 乙: 'B' } : { 甲: 'B', 乙: 'A' };
      const b = await read(join(stageDir(s, 'brief'), 'brief.md'));
      const r = await run(s, 'review', 'judge', {
        agent: s.agents.review, cwd: s.repo, access: 'read', system: P.REVIEW_SYSTEM, schema: P.reviewSchema,
        prompt: P.reviewPrompt(b, await planOf(s.reviewMap.甲), await planOf(s.reviewMap.乙), s.reviewFeedback),
      });
      await writeFile(join(d, 'review.json'), JSON.stringify({ map: s.reviewMap, ...r.structured }, null, 2));
      await writeFile(reviewMd, P.renderReview(r.structured, s.reviewMap));
      await writeFile(finalFile, r.structured.final_plan);
    }
    s.reviewFeedback = undefined;
    await saveState(s);
    await markDone(s, 'review');
  }

  for (;;) {
    console.log('\n' + (await read(reviewMd)));
    console.log(`定稿方案：${finalFile}`);
    const opts: Option[] = [
      { key: 'y', label: '通过定稿，交给主笔' },
      { key: 'v', label: '查看定稿方案' },
      { key: 'e', label: '编辑定稿方案' },
    ];
    if (s.reviewMap && !s.planRejected) {
      opts.push({ key: 'a', label: '推翻评审：直接用方案 A 原文' }, { key: 'bb', label: '推翻评审：直接用方案 B 原文' });
      opts.push({ key: 'r', label: '附意见，重新评审' });
    }
    opts.push(BACK);
    const k = await choose('拍板：定稿方案', opts);
    if (k === 'y') { await decide(s, 'review', 'approve'); await clearFrom(s, 'exec'); s.fixIssues = undefined; return 'exec'; }
    if (k === 'v') { page(finalFile); continue; }
    if (k === 'e') { editFile(finalFile); await decide(s, 'review', 'edit'); continue; }
    if (k === 'a' || k === 'bb') {
      const x = k === 'a' ? 'A' : 'B';
      await writeFile(finalFile, await planOf(x));
      await decide(s, 'review', `override-${x}`);
      console.log(c.yellow(`定稿已替换为方案 ${x} 原文`));
      continue;
    }
    if (k === 'r') {
      s.reviewFeedback = await askMultiline('给评审的意见');
      await decide(s, 'review', 'redo', s.reviewFeedback);
      await clearFrom(s, 'review');
      return 'review';
    }
    const to = await chooseBack(s, 'review');
    if (to) return to;
  }
}

// ── 04 主笔 ───────────────────────────────────────────
async function ensureWorktree(s: RunState) {
  if (!existsSync(s.worktree)) await g.addWorktree(s.repo, s.worktree, s.branch, s.baseSha);
}

async function exec(s: RunState): Promise<Next> {
  const d = await dirOf(s, 'exec');
  title(`${STAGE_NAMES.exec}　1 个模型：按定稿方案执行`);
  const logFile = join(d, 'exec-log.md');

  if (!isDone(s, 'exec')) {
    await ensureWorktree(s);
    s.execAttempt += 1;
    let prompt: string;
    let resume: string | undefined;
    if (s.fixIssues) {
      // 在上一版基础上修，续接同一会话，保留上下文
      prompt = P.fixPrompt(s.fixIssues);
      resume = s.execSession;
    } else {
      await g.resetTo(s.worktree, s.baseSha);
      s.verifyAttempt = 0;
      const b = await read(join(stageDir(s, 'brief'), 'brief.md'));
      prompt = P.execPrompt(b, await read(join(stageDir(s, 'review'), 'plan-final.md')));
    }
    console.log(c.dim(`  工作区：${s.worktree}（分支 ${s.branch}）`));
    const r = await run(s, 'exec', `exec-${s.execAttempt}`, { agent: s.agents.exec, cwd: s.worktree, access: 'write', system: P.EXEC_SYSTEM, prompt, resume });
    s.execSession = r.sessionId;
    const committed = await g.commitAll(s.worktree, `paiban: 主笔第 ${s.execAttempt} 轮`);
    if (!committed) console.log(c.yellow('  本轮没有产生代码改动'));
    await appendFile(logFile, `\n\n# 第 ${s.execAttempt} 轮${s.fixIssues ? '（修复复核问题）' : ''}\n\n${r.text}\n`);
    await writeFile(join(d, 'diff.patch'), await g.diff(s.worktree, s.baseSha));
    await saveState(s);
    await markDone(s, 'exec');
  }

  for (;;) {
    console.log('\n' + c.bold('改动统计：') + '\n' + ((await g.diffStat(s.worktree, s.baseSha)) || '（无改动）'));
    console.log(c.dim(`执行日志：${logFile}`));
    const k = await choose('拍板：主笔产出', [
      { key: 'y', label: '交给复核' },
      { key: 'l', label: '查看执行日志' },
      { key: 'd', label: '查看完整改动' },
      { key: 'r', label: '附意见，在当前基础上继续改' },
      { key: 'x', label: '推倒重来（回到基线重新实现）' },
      BACK,
    ]);
    if (k === 'y') { await decide(s, 'exec', 'approve'); await clearFrom(s, 'verify'); return 'verify'; }
    if (k === 'l') { page(logFile); continue; }
    if (k === 'd') { page(join(d, 'diff.patch')); continue; }
    if (k === 'r') {
      s.fixIssues = await askMultiline('给主笔的修改意见');
      await decide(s, 'exec', 'revise', s.fixIssues);
      await clearFrom(s, 'exec');
      return 'exec';
    }
    if (k === 'x') {
      s.fixIssues = undefined;
      await decide(s, 'exec', 'restart');
      await clearFrom(s, 'exec');
      return 'exec';
    }
    const to = await chooseBack(s, 'exec');
    if (to) return to;
  }
}

// ── 05 复核 ───────────────────────────────────────────
async function verify(s: RunState): Promise<Next> {
  const d = await dirOf(s, 'verify');
  title(`${STAGE_NAMES.verify}　1 个模型：逐项审查，向我汇报`);
  const vjson = join(d, 'verify.json');
  const vmd = join(d, 'verify.md');

  if (!isDone(s, 'verify')) {
    if (s.agents.verify === s.agents.exec) console.log(c.yellow('  注意：复核与主笔是同一个模型'));
    s.verifyAttempt += 1;
    const b = await read(join(stageDir(s, 'brief'), 'brief.md'));
    const planText = await read(join(stageDir(s, 'review'), 'plan-final.md'));
    const execLog = await read(join(stageDir(s, 'exec'), 'exec-log.md'));
    const head = await g.headSha(s.worktree);
    const r = await run(s, 'verify', `verify-${s.verifyAttempt}`, {
      agent: s.agents.verify, cwd: s.worktree, access: 'write', system: P.VERIFY_SYSTEM, schema: P.verifySchema,
      prompt: P.verifyPrompt(b, planText, execLog, s.baseSha),
    });
    // 复核需要能跑测试所以给了写权限；跑完把它留下的任何痕迹清掉
    if (!(await g.isClean(s.worktree)) || (await g.headSha(s.worktree)) !== head) {
      console.log(c.yellow('  复核过程中工作区被改动，已还原'));
      await g.resetTo(s.worktree, head);
    }
    await writeFile(vjson, JSON.stringify(r.structured, null, 2));
    await writeFile(vmd, P.renderVerify(r.structured));
    await markDone(s, 'verify');
  }

  const v = JSON.parse(await read(vjson));
  for (;;) {
    console.log('\n' + (await read(vmd)));
    const loops = s.verifyAttempt;
    const opts: Option[] = [
      { key: 'y', label: v.verdict === 'pass' ? '接受' : '仍然接受（忽略复核意见）' },
      { key: 'f', label: `带问题打回主笔修复${loops >= MAX_VERIFY_LOOPS ? c.yellow(`（已循环 ${loops} 轮）`) : ''}` },
      BACK,
    ];
    const k = await choose('拍板：复核结论', opts);
    if (k === 'y') { await decide(s, 'verify', 'accept'); return 'done'; }
    if (k === 'f') {
      const extra = await askMultiline('补充给主笔的意见（可留空）');
      s.fixIssues = [...v.issues.map((x: string, i: number) => `${i + 1}. ${x}`), extra && `补充：${extra}`].filter(Boolean).join('\n');
      await decide(s, 'verify', 'send-back', s.fixIssues);
      await clearFrom(s, 'exec');
      return 'exec';
    }
    const to = await chooseBack(s, 'verify');
    if (to) return to;
  }
}

async function finish(s: RunState) {
  title('完成');
  console.log(`分支：${c.teal(s.branch)}\n工作区：${s.worktree}\n累计花费（仅 claude 有统计）：$${s.costUsd.toFixed(2)}`);
  const cur = await g.currentBranch(s.repo);
  const k = await choose(`合并到仓库当前分支 ${cur}？`, [
    { key: 'y', label: `合并（git merge --no-ff ${s.branch}）` },
    { key: 'n', label: '先不合并，我自己处理' },
  ]);
  if (k === 'y') {
    if (!(await g.isClean(s.repo))) {
      console.log(c.red('仓库有未提交的改动，先处理后再手动合并：') + `\n  git merge --no-ff ${s.branch}`);
      return;
    }
    await g.git(s.repo, 'merge', '--no-ff', '-m', `paiban: ${s.request.split('\n')[0].slice(0, 60)}`, s.branch);
    await decide(s, 'verify', 'merged', cur);
    console.log(c.green('已合并。') + c.dim(`可清理工作区：git worktree remove ${s.worktree}`));
  }
}

const HANDLERS: Record<StageId, (s: RunState) => Promise<Next>> = { brief, plan, review, exec, verify };

export async function drive(s: RunState) {
  while (s.stage !== 'done') {
    s.stage = await HANDLERS[s.stage](s);
    await saveState(s);
  }
  await finish(s);
}

