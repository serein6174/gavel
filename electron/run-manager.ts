import { modelInfo } from '../src/models.ts';
// 管理所有运行：每个运行一个 GuiDesk，决策卡和对话输入挂起等待界面回答。
import { readFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative } from 'node:path';
import type { Answer, CardStage, DecisionCard, Desk, NoticeLevel, ProgressEvent } from '../src/desk.ts';
import { createRun, drive } from '../src/engine/driver.ts';
import { currentStage, runTemplate, stageArtifacts, stageViews } from '../src/engine/status.ts';
import { currentAttempt, listRuns, loadRun, lockRun, noteUnpriced, saveRun, type RunV2 } from '../src/state.ts';
import { runDir } from '../src/store.ts';
import type { Template } from '../src/template/types.ts';
import { checkBindings, order } from '../src/template/validate.ts';
import { outlineOf } from '../src/template/outline.ts';
import type { BtwMsg, ChatMsg, Notice, RunStatus, RunView, StageArtifacts } from '../src/view.ts';
import { callAgent } from '../src/agents.ts';

const MAX_LOG = 400;
const MAX_NOTICES = 50;

interface Live {
  state: RunV2;
  // 这次运行用的模板（运行目录里的那份副本）
  t: Template;
  status: RunStatus;
  active: boolean;
  card?: DecisionCard;
  answer?: (a: Answer) => void;
  chatReply?: (t: string | null) => void;
  chat: ChatMsg[];
  btw: BtwMsg[];
  btwSession?: string;
  log: ProgressEvent[];
  notices: Notice[];
  error?: string;
}

// chat.md 由「## 我 / ## 模型」分段
function parseChat(md: string): ChatMsg[] {
  const parts = md.split(/^## (我|模型)\s*$/m); // [前言, 角色, 正文, 角色, 正文…]
  const out: ChatMsg[] = [];
  for (let i = 1; i < parts.length; i += 2) out.push({ who: parts[i] === '我' ? 'me' : 'model', text: (parts[i + 1] ?? '').trim() });
  return out;
}

export class RunManager {
  private runs = new Map<string, Live>();
  private broken = new Map<string, string>();
  private timers = new Map<string, NodeJS.Timeout>();
  private changingModels = new Set<string>();
  private emit: (v: RunView) => void;
  onWaitingChange?: (waiting: RunView[]) => void;

  constructor(emit: (v: RunView) => void) {
    this.emit = emit;
  }

  async load() {
    for (const s of await listRuns()) {
      if (this.runs.has(s.id)) continue;
      // 读不了的运行（比如旧版转换失败）单独列出来，不影响其他运行
      if ('error' in s) { this.broken.set(s.id, s.error); continue; }
      let t: Template;
      try { t = await runTemplate(s); } catch (e: any) { this.broken.set(s.id, e?.message ?? String(e)); continue; }
      this.runs.set(s.id, { state: s, t, status: s.done ? 'done' : 'paused', active: false, chat: await this.loadChat(s, t), btw: [], log: [], notices: [] });
    }
  }

  // 对话积木的记录按「## 我 / ## 模型」分段存在积木目录里
  private async loadChat(s: RunV2, t: Template): Promise<ChatMsg[]> {
    const chat = order(t).find((x) => x.kind === 'chat');
    if (!chat) return [];
    try { return parseChat(await readFile(join(runDir(s.id), 'stages', chat.id, 'chat.md'), 'utf8')); } catch { return []; /* 还没开聊 */ }
  }

  view(id: string): RunView {
    const err = this.broken.get(id);
    if (err !== undefined) {
      return {
        id, repo: '', repoName: '无法读取', request: err.split('\n')[0], stage: 'done', stages: [], outline: [], btw: [], templateName: '', status: 'error',
        chat: [], log: [], notices: [], error: err, costUsd: 0, costApiUsd: 0, unpricedModels: [], roles: {}, workspaceKind: 'git', branch: '', worktree: '', baseSha: '', merged: false,
      };
    }
    const l = this.runs.get(id)!;
    const s = l.state;
    const w = s.workspace;
    return {
      id: s.id, repo: w.repo, repoName: basename(w.repo), request: s.params.request ?? '',
      stage: currentStage(s, l.t)?.id ?? 'done', stages: stageViews(s, l.t), outline: outlineOf(l.t), btw: l.btw, templateName: l.t.name, status: l.status,
      card: l.card, chat: l.chat, log: l.log, notices: l.notices, error: l.error, costUsd: s.costUsd, costApiUsd: s.costApiUsd ?? 0, unpricedModels: s.unpricedModels ?? [], budgetUsd: s.budgetUsd,
      roles: s.roles, workspaceKind: w.kind, branch: w.branch, worktree: w.path, baseSha: w.baseSha,
      editableRoles: Object.entries(l.t.roles).map(([id, role]) => ({ id, label: role.label ?? id, optional: role.optional })),
      merged: s.decisions.some((d) => d.action === 'merged'),
    };
  }

  list(): RunView[] {
    return [...this.runs.keys(), ...this.broken.keys()].sort().reverse().map((id) => this.view(id));
  }

  // 进度事件很密，合并推送
  private push(id: string, now = false) {
    clearTimeout(this.timers.get(id));
    const send = () => {
      this.timers.delete(id);
      this.emit(this.view(id));
      this.onWaitingChange?.(this.list().filter((v) => v.status === 'waiting' || v.status === 'chat'));
    };
    if (now) send();
    else this.timers.set(id, setTimeout(send, 80));
  }

  async create(repo: string, request: string, templateId: string, roles: Record<string, string>, opts?: { params?: Record<string, string>; budgetUsd?: number; pageCheck?: boolean; decisionsByStage?: Record<string, string> }): Promise<string> {
    const s = await createRun(repo, request, templateId, roles, opts);
    const t = await runTemplate(s);
    const chat: ChatMsg[] = order(t)[0]?.kind === 'chat' ? [{ who: 'me', text: request }] : [];
    this.runs.set(s.id, { state: s, t, status: 'paused', active: false, chat, btw: [], log: [], notices: [] });
    this.start(s.id);
    return s.id;
  }

  async resume(id: string) {
    const l = this.runs.get(id);
    if (!l) throw new Error(`找不到运行 ${id}`);
    if (l.active || this.changingModels.has(id)) return;
    // 命令行可能改过进度，从磁盘重新读
    const state = await loadRun(id);
    if (l.active || this.changingModels.has(id)) return;
    l.state = state;
    this.start(id);
  }

  async changeModels(id: string, updates: Record<string, string>) {
    const live = this.runs.get(id);
    const stage = live && currentStage(live.state, live.t);
    const safeGate = live && stage && live.status === 'waiting' && currentAttempt(live.state, live.t, stage.id);
    if (!live || !stage || (live.active && !safeGate && live.status !== 'chat') || this.changingModels.has(id)) {
      throw new Error('请在等待回复、确认或运行暂停时切换模型');
    }
    this.changingModels.add(id);
    let release: (() => Promise<void>) | undefined;
    try {
      if (!live.active) {
        release = await lockRun(id);
        live.state = await loadRun(id);
      }
      const run = live.state;
      if (run.done) throw new Error('这次运行已完成');
      const before = run.roles;
      const next = { ...before, ...updates };
      const { errors } = checkBindings(live.t, next);
      if (errors.length) throw new Error(errors.join('\n'));
      const changed = Object.keys(next).filter((role) => next[role] !== before[role]);
      if (!changed.length) return;

      const attempts = Object.values(run.nodes).flatMap((node) => node.attempts).filter((attempt) => !attempt.roleModels);
      const sessions = order(live.t).filter((step) => step.role && changed.includes(step.role))
        .map((step) => run.nodes[step.id]).filter((node) => node?.session)
        .map((node) => ({ node, session: node.session }));
      for (const attempt of attempts) attempt.roleModels = before;
      for (const { node } of sessions) node.session = undefined;
      run.roles = next;
      run.decisions.push({
        at: new Date().toISOString(), stage: currentStage(run, live.t)?.id ?? stage.id, action: 'change-models',
        note: changed.map((role) => `${role}: ${before[role]} → ${next[role]}`).join(', '),
      });
      try { await saveRun(run); } catch (error) {
        run.roles = before;
        run.decisions.pop();
        for (const attempt of attempts) delete attempt.roleModels;
        for (const { node, session } of sessions) node.session = session;
        throw error;
      }
      if (changed.includes(Object.keys(live.t.roles)[0])) live.btwSession = undefined;
      this.push(id, true);
    } finally {
      try { await release?.(); } finally { this.changingModels.delete(id); }
    }
  }

  // 顺便问一句：另起一个只读的会话来答，不碰正在干活的那个模型，也不改这次运行的任何产出
  async btw(id: string, question: string): Promise<void> {
    const l = this.runs.get(id);
    if (!l) throw new Error(`找不到运行 ${id}`);
    if (!question.trim()) return;
    const { state: s, t } = l;
    // 用流程里第一个角色的模型来答
    const model = s.roles[Object.keys(t.roles)[0]] ?? 'claude';
    const msg: BtwMsg = { q: question.trim(), model };
    l.btw.push(msg);
    this.push(id, true);
    try {
      let system: string | undefined;
      if (!l.btwSession) {
        // 把这次运行到目前为止定下来的东西给它看
        const parts: string[] = [];
        let size = 0;
        for (const st of order(t)) {
          for (const a of stageArtifacts(s, t, st.id).artifacts) {
            if (a.kind !== 'markdown' || size > 40_000) continue;
            const text = (await readFile(a.path, 'utf8').catch(() => '')).slice(0, 6000);
            if (!text.trim()) continue;
            size += text.length;
            parts.push(`## ${st.name}：${a.label}\n${text}`);
          }
        }
        const at = currentStage(s, t);
        system = `用户正在等一个多步骤的流程跑完，趁这个空档顺便问你一句。你和正在干活的模型不是同一个会话。
- 只回答问题。不要修改任何文件，不要替用户做流程里的决定。
- 回答简短直接；需要了解现状时可以读当前目录里的文件。

这次运行用的流程是「${t.name}」，需求是：
${s.params.request ?? ''}

现在进行到：${at ? at.name : '已经全部走完'}。到目前为止的产出：

${parts.join('\n\n') || '（还没有产出）'}`;
      }
      const r = await callAgent({ agent: model, cwd: s.workspace.repo, access: 'read', system, prompt: msg.q, resume: l.btwSession });
      if (s.roles[Object.keys(t.roles)[0]] === model) l.btwSession = r.sessionId;
      msg.a = r.text.trim() || '（没有回答）';
      s.costUsd += r.costUsd ?? 0;
      if (modelInfo(model)?.api) s.costApiUsd = (s.costApiUsd ?? 0) + (r.costUsd ?? 0);
      if (r.unpriced) noteUnpriced(s, model);
    } catch (e: any) {
      msg.error = e?.message ?? String(e);
    }
    this.push(id, true);
  }

  private start(id: string) {
    const l = this.runs.get(id)!;
    l.active = true;
    l.status = 'running';
    l.error = undefined;
    this.push(id, true);
    drive(l.state, this.deskFor(l))
      .then(() => {
        l.status = l.state.done ? 'done' : 'paused';
      })
      .catch((e: any) => {
        l.status = 'error';
        l.error = e?.message ?? String(e);
      })
      .finally(() => {
        l.active = false;
        l.card = undefined;
        l.answer = l.chatReply = undefined;
        this.push(id, true);
      });
  }

  answer(id: string, a: Answer) {
    if (this.changingModels.has(id)) throw new Error('正在保存模型选择，请稍后再确认');
    const l = this.runs.get(id);
    if (!l?.answer) throw new Error('该运行当前没有待确认的事项');
    const resolve = l.answer;
    l.answer = undefined;
    l.card = undefined;
    l.status = 'running';
    this.push(id, true);
    resolve(a);
  }

  chat(id: string, text: string | null) {
    if (this.changingModels.has(id)) throw new Error('正在保存模型选择，请稍后再发送');
    const l = this.runs.get(id);
    if (!l?.chatReply) throw new Error('该运行当前未在等待回复');
    // 和命令行一样，单独发一句 /定 就是确定方向
    if (text?.trim() === '/定') text = null;
    const resolve = l.chatReply;
    l.chatReply = undefined;
    if (text !== null && text.trim()) l.chat.push({ who: 'me', text });
    l.status = 'running';
    this.push(id, true);
    resolve(text);
  }

  private deskFor(l: Live): Desk {
    const id = l.state.id;
    // 现在在哪一步：提示记在这一步名下
    let at: string | undefined;
    const note = (level: NoticeLevel, text: string) => {
      l.notices.push({ level, text, at: new Date().toISOString(), stage: at });
      if (l.notices.length > MAX_NOTICES) l.notices.shift();
    };
    return {
      enterStage: (_s, stage: CardStage) => {
        at = stage;
        l.status = 'running';
        this.push(id, true);
      },
      decide: (_s, card) =>
        new Promise<Answer>((resolve) => {
          l.card = card;
          l.answer = resolve;
          l.status = 'waiting';
          this.push(id, true);
        }),
      chatReply: (_s, text) => {
        l.chat.push({ who: 'model', text });
        this.push(id);
      },
      chatInput: () =>
        new Promise<string | null>((resolve) => {
          l.chatReply = resolve;
          l.status = 'chat';
          this.push(id, true);
        }),
      progress: (_s, ev) => {
        const last = l.log.at(-1);
        if (ev.kind === 'preview' && last?.kind === 'preview' && last.stage === ev.stage && last.label === ev.label) {
          l.log[l.log.length - 1] = ev;
        } else l.log.push(ev);
        if (l.log.length > MAX_LOG) l.log.splice(0, l.log.length - MAX_LOG);
        this.push(id);
      },
      notice: (_s, level, text) => {
        note(level, text);
        this.push(id);
      },
      stateChanged: (s) => {
        l.state = s as RunV2;
        this.push(id);
      },
    };
  }

  // 某块积木已有的产出，供界面查看历史
  stageArtifacts(id: string, stage: string): StageArtifacts {
    const l = this.runs.get(id);
    return l ? stageArtifacts(l.state, l.t, stage) : { artifacts: [] };
  }

  // 运行目录和各运行的工作区、仓库之内的文件才允许界面读写
  allowedPath(p: string, home: string): boolean {
    // 用相对路径判断是否在某个目录之内，不假定路径分隔符（Windows 是反斜杠）
    const inside = (dir: string) => { const r = relative(dir, p); return !!r && !r.startsWith('..') && !isAbsolute(r); };
    if (inside(home)) return true;
    for (const l of this.runs.values()) if (inside(l.state.workspace.path) || inside(l.state.workspace.repo)) return true;
    return false;
  }

  // 某个仓库里正在进行的运行有几个（模型在跑，或者等你拍板、等你回复）
  activeIn(repo: string): number {
    return [...this.runs.values()].filter((l) => l.state.workspace.repo === repo && l.active).length;
  }

  runningCount() {
    return [...this.runs.values()].filter((l) => l.active && l.status === 'running').length;
  }
}
