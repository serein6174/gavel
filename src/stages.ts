// 五个阶段：每个阶段先让模型干活（产出写进阶段目录并打 .done 标记），再提出决策卡由拍板台回答。
// 中断后续跑时，已打标记的阶段直接进入拍板，不重复调用模型。
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, rm, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { callAgent, type AgentCall } from './agents.ts';
import type { Action, Answer, DecisionCard, Desk } from './desk.ts';
import * as g from './git.ts';
import * as P from './prompts.ts';
import { STAGES, stageDir, saveState, type RunState, type StageId } from './store.ts';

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

const backAction = (): Action => ({ key: 'b', label: '回退到前面某一步', input: 'back' });
const backTo = (cur: StageId) => STAGES.slice(0, STAGES.indexOf(cur));

// 处理回退：记录决策、作废目标阶段及之后的产出
async function goBack(s: RunState, cur: StageId, a: Answer): Promise<StageId> {
  const to = a.stage! as StageId;
  await decide(s, cur, 'back', to);
  await clearFrom(s, to);
  s.fixIssues = undefined;
  return to;
}

class Stages {
  private s: RunState;
  private desk: Desk;
  constructor(s: RunState, desk: Desk) {
    this.s = s;
    this.desk = desk;
  }

  private async run(stage: StageId, label: string, call: Omit<AgentCall, 'logFile' | 'onEvent'>) {
    const s = this.s;
    const d = await dirOf(s, stage);
    const ev = (kind: 'start' | 'tool' | 'cmd' | 'file' | 'text', text: string) =>
      this.desk.progress(s, { label, kind, text, at: new Date().toISOString() });
    ev('start', `${label}：${call.agent}${call.resume ? '（续接会话）' : ''}`);
    const r = await callAgent({ ...call, logFile: join(d, `${label}.jsonl`), onEvent: ev });
    s.costUsd += r.costUsd ?? 0;
    await this.save();
    return r;
  }

  private async save() {
    await saveState(this.s);
    this.desk.stateChanged?.(this.s);
  }

  private ask(card: DecisionCard) {
    return this.desk.decide(this.s, card);
  }

  // ── 01 创意 ─────────────────────────────────────────
  async brief(): Promise<Next> {
    const { s, desk } = this;
    const d = await dirOf(s, 'brief');
    const briefFile = join(d, 'brief.md');
    desk.enterStage(s, 'brief', '我 + 1 个模型：一起发散、定方向');

    if (!isDone(s, 'brief')) {
      const chat = (who: string, text: string) => appendFile(join(d, 'chat.md'), `\n## ${who}\n\n${text}\n`);
      let msg: string | null | undefined = s.briefSession ? undefined : s.request;
      if (msg) await chat('我', msg);
      else desk.notice(s, 'info', '（继续之前的对话）');
      for (;;) {
        if (msg) {
          const r = await this.run('brief', 'chat', { agent: s.agents.brief, cwd: s.repo, access: 'read', system: P.BRIEF_SYSTEM, prompt: msg, resume: s.briefSession });
          s.briefSession = r.sessionId;
          await this.save();
          await chat('模型', r.text);
          desk.chatReply(s, r.text);
        }
        msg = await desk.chatInput(s);
        if (msg === null) break;
        if (!msg.trim()) { msg = undefined; continue; }
        await chat('我', msg);
      }
      const r = await this.run('brief', 'finalize', { agent: s.agents.brief, cwd: s.repo, access: 'none', prompt: P.BRIEF_FINALIZE, schema: P.briefSchema, resume: s.briefSession });
      await writeFile(briefFile, P.renderBrief(r.structured));
      await markDone(s, 'brief');
    }

    for (;;) {
      const a = await this.ask({
        stage: 'brief', title: '拍板：方向简报',
        summary: await read(briefFile),
        artifacts: [{ kind: 'markdown', label: '方向简报', path: briefFile }],
        actions: [
          { key: 'y', label: '通过，进入规划' },
          { key: 'e', label: '直接编辑简报', input: 'edit', editPath: briefFile },
          { key: 'c', label: '回去继续聊，再重新生成' },
        ],
      });
      if (a.key === 'y') { await decide(s, 'brief', 'approve'); return 'plan'; }
      if (a.key === 'e') { await decide(s, 'brief', 'edit'); continue; }
      await decide(s, 'brief', 'continue-chat');
      await clearFrom(s, 'brief');
      return 'brief';
    }
  }

  // ── 02 规划 ─────────────────────────────────────────
  async plan(): Promise<Next> {
    const { s, desk } = this;
    const d = await dirOf(s, 'plan');
    desk.enterStage(s, 'plan', '2 个模型：各自独立出方案');
    const fa = join(d, 'plan-A.md');
    const fb = join(d, 'plan-B.md');

    if (!isDone(s, 'plan')) {
      const b = await read(join(stageDir(s, 'brief'), 'brief.md'));
      const prompt = P.planPrompt(b, s.planFeedback);
      // 两份方案并行、互不可见
      const [ra, rb] = await Promise.all([
        this.run('plan', 'A', { agent: s.agents.planA, cwd: s.repo, access: 'read', system: P.PLAN_SYSTEM, prompt }),
        this.run('plan', 'B', { agent: s.agents.planB, cwd: s.repo, access: 'read', system: P.PLAN_SYSTEM, prompt }),
      ]);
      await writeFile(fa, ra.text);
      await writeFile(fb, rb.text);
      s.planRejected = undefined;
      s.planFeedback = undefined;
      await this.save();
      await markDone(s, 'plan');
    }

    const a = await this.ask({
      stage: 'plan', title: '拍板：两份方案', layout: 'compare',
      artifacts: [
        { kind: 'markdown', label: `方案 A（${s.agents.planA}）`, path: fa },
        { kind: 'markdown', label: `方案 B（${s.agents.planB}）`, path: fb },
      ],
      actions: [
        { key: 'y', label: '都送去评审' },
        { key: 'na', label: '否掉 A，只留 B' },
        { key: 'nb', label: '否掉 B，只留 A' },
        { key: 'r', label: '附意见，两份都重出', input: 'text', inputPrompt: '给两位规划者的意见' },
        backAction(),
      ],
      backTo: backTo('plan'),
    });
    if (a.key === 'r') {
      s.planFeedback = a.text;
      await decide(s, 'plan', 'redo', s.planFeedback);
      await clearFrom(s, 'plan');
      return 'plan';
    }
    if (a.key === 'b') return goBack(s, 'plan', a);
    s.planRejected = a.key === 'na' ? 'A' : a.key === 'nb' ? 'B' : undefined;
    await decide(s, 'plan', a.key === 'y' ? 'approve' : `reject-${s.planRejected}`);
    await clearFrom(s, 'review');
    return 'review';
  }

  // ── 03 评审 ─────────────────────────────────────────
  async review(): Promise<Next> {
    const { s, desk } = this;
    const d = await dirOf(s, 'review');
    desk.enterStage(s, 'review', '1 个模型：评价两份方案，选取并汇总');
    const finalFile = join(d, 'plan-final.md');
    const reviewMd = join(d, 'review.md');
    const reviewJson = join(d, 'review.json');
    const pd = stageDir(s, 'plan');
    const planOf = (x: 'A' | 'B') => read(join(pd, `plan-${x}.md`));

    if (!isDone(s, 'review')) {
      if (s.planRejected) {
        // 只剩一份方案，不需要比较，直接作为定稿候选
        const keep = s.planRejected === 'A' ? 'B' : 'A';
        await writeFile(finalFile, await planOf(keep));
        await writeFile(reviewMd, `# 评审跳过\n\n方案 ${s.planRejected} 已被否掉，直接采用方案 ${keep}。\n`);
        await rm(reviewJson, { force: true });
      } else {
        // 匿名 + 随机顺序，防止位置偏好
        s.reviewMap = Math.random() < 0.5 ? { 甲: 'A', 乙: 'B' } : { 甲: 'B', 乙: 'A' };
        const b = await read(join(stageDir(s, 'brief'), 'brief.md'));
        const r = await this.run('review', 'judge', {
          agent: s.agents.review, cwd: s.repo, access: 'read', system: P.REVIEW_SYSTEM, schema: P.reviewSchema,
          prompt: P.reviewPrompt(b, await planOf(s.reviewMap.甲), await planOf(s.reviewMap.乙), s.reviewFeedback),
        });
        await writeFile(reviewJson, JSON.stringify({ map: s.reviewMap, ...r.structured }, null, 2));
        await writeFile(reviewMd, P.renderReview(r.structured, s.reviewMap));
        await writeFile(finalFile, r.structured.final_plan);
      }
      s.reviewFeedback = undefined;
      await this.save();
      await markDone(s, 'review');
    }

    const compared = !!s.reviewMap && !s.planRejected;
    for (;;) {
      const actions: Action[] = [
        { key: 'y', label: '通过定稿，交给主笔' },
        { key: 'e', label: '编辑定稿方案', input: 'edit', editPath: finalFile },
      ];
      if (compared) {
        actions.push(
          { key: 'a', label: '推翻评审：直接用方案 A 原文' },
          { key: 'bb', label: '推翻评审：直接用方案 B 原文' },
          { key: 'r', label: '附意见，重新评审', input: 'text', inputPrompt: '给评审的意见' },
        );
      }
      actions.push(backAction());
      const a = await this.ask({
        stage: 'review', title: '拍板：定稿方案',
        artifacts: [
          compared
            ? { kind: 'review', label: '评审结果', json: reviewJson, md: reviewMd }
            : { kind: 'markdown', label: '评审结果', path: reviewMd },
          { kind: 'markdown', label: '定稿方案', path: finalFile },
        ],
        actions, backTo: backTo('review'),
      });
      if (a.key === 'y') {
        await decide(s, 'review', 'approve');
        await clearFrom(s, 'exec');
        s.fixIssues = undefined;
        return 'exec';
      }
      if (a.key === 'e') { await decide(s, 'review', 'edit'); continue; }
      if (a.key === 'a' || a.key === 'bb') {
        const x = a.key === 'a' ? 'A' : 'B';
        await writeFile(finalFile, await planOf(x));
        await decide(s, 'review', `override-${x}`);
        desk.notice(s, 'warn', `定稿已替换为方案 ${x} 原文`);
        continue;
      }
      if (a.key === 'r') {
        s.reviewFeedback = a.text;
        await decide(s, 'review', 'redo', s.reviewFeedback);
        await clearFrom(s, 'review');
        return 'review';
      }
      return goBack(s, 'review', a);
    }
  }

  // ── 04 主笔 ─────────────────────────────────────────
  async exec(): Promise<Next> {
    const { s, desk } = this;
    const d = await dirOf(s, 'exec');
    desk.enterStage(s, 'exec', '1 个模型：按定稿方案执行');
    const logFile = join(d, 'exec-log.md');
    const patch = join(d, 'diff.patch');

    if (!isDone(s, 'exec')) {
      if (!existsSync(s.worktree)) await g.addWorktree(s.repo, s.worktree, s.branch, s.baseSha);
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
      desk.notice(s, 'info', `工作区：${s.worktree}（分支 ${s.branch}）`);
      const r = await this.run('exec', `exec-${s.execAttempt}`, { agent: s.agents.exec, cwd: s.worktree, access: 'write', system: P.EXEC_SYSTEM, prompt, resume });
      s.execSession = r.sessionId;
      const committed = await g.commitAll(s.worktree, `gavel: 主笔第 ${s.execAttempt} 轮`);
      if (!committed) desk.notice(s, 'warn', '本轮没有产生代码改动');
      await appendFile(logFile, `\n\n# 第 ${s.execAttempt} 轮${s.fixIssues ? '（修复复核问题）' : ''}\n\n${r.text}\n`);
      await writeFile(patch, await g.diff(s.worktree, s.baseSha));
      await this.save();
      await markDone(s, 'exec');
    }

    const a = await this.ask({
      stage: 'exec', title: '拍板：主笔产出',
      summary: '改动统计：\n' + ((await g.diffStat(s.worktree, s.baseSha)) || '（无改动）'),
      artifacts: [
        { kind: 'diff', label: '完整改动', path: patch },
        { kind: 'markdown', label: '执行日志', path: logFile },
      ],
      actions: [
        { key: 'y', label: '交给复核' },
        { key: 'r', label: '附意见，在当前基础上继续改', input: 'text', inputPrompt: '给主笔的修改意见' },
        { key: 'x', label: '推倒重来（回到基线重新实现）', danger: true },
        backAction(),
      ],
      backTo: backTo('exec'),
    });
    if (a.key === 'y') { await decide(s, 'exec', 'approve'); await clearFrom(s, 'verify'); return 'verify'; }
    if (a.key === 'r') {
      s.fixIssues = a.text;
      await decide(s, 'exec', 'revise', s.fixIssues);
      await clearFrom(s, 'exec');
      return 'exec';
    }
    if (a.key === 'x') {
      s.fixIssues = undefined;
      await decide(s, 'exec', 'restart');
      await clearFrom(s, 'exec');
      return 'exec';
    }
    return goBack(s, 'exec', a);
  }

  // ── 05 复核 ─────────────────────────────────────────
  async verify(): Promise<Next> {
    const { s, desk } = this;
    const d = await dirOf(s, 'verify');
    desk.enterStage(s, 'verify', '1 个模型：逐项审查，向我汇报');
    const vjson = join(d, 'verify.json');
    const vmd = join(d, 'verify.md');

    if (!isDone(s, 'verify')) {
      if (s.agents.verify === s.agents.exec) desk.notice(s, 'warn', '注意：复核与主笔是同一个模型');
      s.verifyAttempt += 1;
      const b = await read(join(stageDir(s, 'brief'), 'brief.md'));
      const planText = await read(join(stageDir(s, 'review'), 'plan-final.md'));
      const execLog = await read(join(stageDir(s, 'exec'), 'exec-log.md'));
      const head = await g.headSha(s.worktree);
      const r = await this.run('verify', `verify-${s.verifyAttempt}`, {
        agent: s.agents.verify, cwd: s.worktree, access: 'write', system: P.VERIFY_SYSTEM, schema: P.verifySchema,
        prompt: P.verifyPrompt(b, planText, execLog, s.baseSha),
      });
      // 复核需要能跑测试所以给了写权限；跑完把它留下的任何痕迹清掉
      if (!(await g.isClean(s.worktree)) || (await g.headSha(s.worktree)) !== head) {
        desk.notice(s, 'warn', '复核过程中工作区被改动，已还原');
        await g.resetTo(s.worktree, head);
      }
      await writeFile(vjson, JSON.stringify(r.structured, null, 2));
      await writeFile(vmd, P.renderVerify(r.structured));
      await this.save();
      await markDone(s, 'verify');
    }

    const v = JSON.parse(await read(vjson));
    const loops = s.verifyAttempt;
    const a = await this.ask({
      stage: 'verify', title: '拍板：复核结论',
      artifacts: [{ kind: 'verify', label: '复核报告', json: vjson, md: vmd }],
      issues: v.issues,
      actions: [
        { key: 'y', label: v.verdict === 'pass' ? '接受' : '仍然接受（忽略复核意见）' },
        { key: 'f', label: `带问题打回主笔修复${loops >= MAX_VERIFY_LOOPS ? `（已循环 ${loops} 轮）` : ''}`, input: 'issues', inputPrompt: '补充给主笔的意见（可留空）' },
        backAction(),
      ],
      backTo: backTo('verify'),
    });
    if (a.key === 'y') { await decide(s, 'verify', 'accept'); return 'done'; }
    if (a.key === 'f') {
      const picked = a.issues ?? v.issues;
      s.fixIssues = [...picked.map((x: string, i: number) => `${i + 1}. ${x}`), a.text && `补充：${a.text}`].filter(Boolean).join('\n');
      await decide(s, 'verify', 'send-back', s.fixIssues);
      await clearFrom(s, 'exec');
      return 'exec';
    }
    return goBack(s, 'verify', a);
  }

  async finish() {
    const { s, desk } = this;
    desk.enterStage(s, 'done', '');
    const cur = await g.currentBranch(s.repo);
    const a = await this.ask({
      stage: 'done', title: `合并到仓库当前分支 ${cur}？`,
      summary: `分支：${s.branch}\n工作区：${s.worktree}\n累计花费（仅 claude 有统计）：$${s.costUsd.toFixed(2)}`,
      artifacts: [{ kind: 'diff', label: '最终改动', path: join(stageDir(s, 'exec'), 'diff.patch') }],
      actions: [
        { key: 'y', label: `合并（git merge --no-ff ${s.branch}）` },
        { key: 'n', label: '先不合并，我自己处理' },
      ],
    });
    if (a.key !== 'y') { await decide(s, 'verify', 'finish'); return; }
    if (!(await g.isClean(s.repo))) {
      desk.notice(s, 'error', `仓库有未提交的改动，先处理后再手动合并：git merge --no-ff ${s.branch}`);
      return;
    }
    await g.git(s.repo, 'merge', '--no-ff', '-m', `gavel: ${s.request.split('\n')[0].slice(0, 60)}`, s.branch);
    await decide(s, 'verify', 'merged', cur);
    desk.notice(s, 'ok', `已合并。可清理工作区：git worktree remove ${s.worktree}`);
  }
}

export async function drive(s: RunState, desk: Desk) {
  const st = new Stages(s, desk);
  while (s.stage !== 'done') {
    s.stage = await st[s.stage]();
    await saveState(s);
    desk.stateChanged?.(s);
  }
  await st.finish();
}
