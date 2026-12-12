// 管理所有运行：每个运行一个 GuiDesk，决策卡和对话输入挂起等待界面回答。
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Answer, Artifact, CardStage, DecisionCard, Desk, NoticeLevel, ProgressEvent } from '../src/desk.ts';
import { createRun } from '../src/runs.ts';
import type { AgentAssign } from '../src/settings.ts';
import { drive } from '../src/stages.ts';
import { listRuns, loadState, stageDir, type RunState, type StageId } from '../src/store.ts';
import type { ChatMsg, Notice, RunStatus, RunView, StageArtifacts } from '../src/view.ts';

const MAX_LOG = 400;
const MAX_NOTICES = 50;

interface Live {
  state: RunState;
  status: RunStatus;
  active: boolean;
  card?: DecisionCard;
  answer?: (a: Answer) => void;
  chatReply?: (t: string | null) => void;
  chat: ChatMsg[];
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
  private timers = new Map<string, NodeJS.Timeout>();
  private emit: (v: RunView) => void;
  onWaitingChange?: (waiting: RunView[]) => void;

  constructor(emit: (v: RunView) => void) {
    this.emit = emit;
  }

  async load() {
    for (const s of await listRuns()) {
      if (this.runs.has(s.id)) continue;
      let chat: ChatMsg[] = [];
      try { chat = parseChat(await readFile(join(stageDir(s, 'brief'), 'chat.md'), 'utf8')); } catch { /* 还没开聊 */ }
      this.runs.set(s.id, { state: s, status: this.restStatus(s), active: false, chat, log: [], notices: [] });
    }
  }

  private restStatus(s: RunState): RunStatus {
    return s.stage === 'done' && s.decisions.some((d) => d.action === 'merged' || d.action === 'finish') ? 'done' : 'paused';
  }

  view(id: string): RunView {
    const l = this.runs.get(id)!;
    const s = l.state;
    return {
      id: s.id, repo: s.repo, repoName: basename(s.repo), request: s.request, stage: s.stage, status: l.status,
      card: l.card, chat: l.chat, log: l.log, notices: l.notices, error: l.error, costUsd: s.costUsd,
      agents: s.agents, branch: s.branch, worktree: s.worktree, baseSha: s.baseSha,
      merged: s.decisions.some((d) => d.action === 'merged'),
    };
  }

  list(): RunView[] {
    return [...this.runs.keys()].sort().reverse().map((id) => this.view(id));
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

  async create(repo: string, request: string, agents: AgentAssign): Promise<string> {
    const s = await createRun(repo, request, agents);
    this.runs.set(s.id, { state: s, status: 'paused', active: false, chat: [{ who: 'me', text: request }], log: [], notices: [] });
    this.start(s.id);
    return s.id;
  }

  async resume(id: string) {
    const l = this.runs.get(id);
    if (!l) throw new Error(`找不到运行 ${id}`);
    if (l.active) return;
    // 命令行可能改过进度，从磁盘重新读
    l.state = await loadState(id);
    this.start(id);
  }

  private start(id: string) {
    const l = this.runs.get(id)!;
    l.active = true;
    l.status = 'running';
    l.error = undefined;
    this.push(id, true);
    drive(l.state, this.deskFor(l))
      .then(() => {
        l.status = this.restStatus(l.state);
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
    const l = this.runs.get(id);
    if (!l?.answer) throw new Error('这个运行当前没有待拍板的卡片');
    const resolve = l.answer;
    l.answer = undefined;
    l.card = undefined;
    l.status = 'running';
    this.push(id, true);
    resolve(a);
  }

  chat(id: string, text: string | null) {
    const l = this.runs.get(id);
    if (!l?.chatReply) throw new Error('这个运行当前不在等你回复');
    const resolve = l.chatReply;
    l.chatReply = undefined;
    if (text !== null && text.trim()) l.chat.push({ who: 'me', text });
    l.status = 'running';
    this.push(id, true);
    resolve(text);
  }

  private deskFor(l: Live): Desk {
    const id = l.state.id;
    const note = (level: NoticeLevel, text: string) => {
      l.notices.push({ level, text, at: new Date().toISOString() });
      if (l.notices.length > MAX_NOTICES) l.notices.shift();
    };
    return {
      enterStage: (_s, _stage: CardStage) => {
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
        l.log.push(ev);
        if (l.log.length > MAX_LOG) l.log.splice(0, l.log.length - MAX_LOG);
        this.push(id);
      },
      notice: (_s, level, text) => {
        note(level, text);
        this.push(id);
      },
      stateChanged: (s) => {
        l.state = s as RunState;
        this.push(id);
      },
    };
  }

  // 某阶段已有的产出，供界面查看历史
  stageArtifacts(id: string, stage: StageId): StageArtifacts {
    const s = this.runs.get(id)!.state;
    const d = stageDir(s, stage);
    const f = (n: string) => join(d, n);
    const md = (label: string, n: string): Artifact => ({ kind: 'markdown', label, path: f(n) });
    let list: Artifact[] = [];
    let layout: 'compare' | undefined;
    if (stage === 'brief') list = [md('方向简报', 'brief.md'), md('对话记录', 'chat.md')];
    if (stage === 'plan') { list = [md(`方案 A（${s.agents.planA}）`, 'plan-A.md'), md(`方案 B（${s.agents.planB}）`, 'plan-B.md')]; layout = 'compare'; }
    if (stage === 'review') {
      list = [
        existsSync(f('review.json')) ? { kind: 'review', label: '评审结果', json: f('review.json'), md: f('review.md') } : md('评审结果', 'review.md'),
        md('定稿方案', 'plan-final.md'),
      ];
    }
    if (stage === 'exec') list = [{ kind: 'diff', label: '代码改动', path: f('diff.patch') }, md('执行日志', 'exec-log.md')];
    if (stage === 'verify') list = [{ kind: 'verify', label: '复核报告', json: f('verify.json'), md: f('verify.md') }];
    const artifacts = list.filter((a) => existsSync(a.kind === 'review' || a.kind === 'verify' ? a.json : a.path));
    return { artifacts, layout: artifacts.length >= 2 ? layout : undefined };
  }

  // 运行目录和各运行的工作区、仓库之内的文件才允许界面读写
  allowedPath(p: string, home: string): boolean {
    if (p.startsWith(home + '/')) return true;
    for (const l of this.runs.values()) if (p.startsWith(l.state.worktree + '/') || p.startsWith(l.state.repo + '/')) return true;
    return false;
  }

  runningCount() {
    return [...this.runs.values()].filter((l) => l.active && l.status === 'running').length;
  }
}
