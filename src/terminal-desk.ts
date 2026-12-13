// 终端决策台：命令行版的全部交互。
// 在终端里：每一步一行状态原地刷新，决策卡用方向键选；被管道或重定向时退回逐行输出、打字母选择。
import { readFile } from 'node:fs/promises';
import type { Answer, CardStage, DecisionCard, Desk, NoticeLevel, ProgressEvent, RunRef } from './desk.ts';
import { unpricedNote } from './state.ts';
import { askMultiline, c, clip, editFile, input, multiSelect, page, select, title, tty, type Option } from './ui.ts';

const NOTICE_COLOR: Record<NoticeLevel, (s: string) => string> = { info: c.dim, warn: c.yellow, ok: c.green, error: c.red };
const PREVIEW_LINES = 40;

// 停在必须由人决定的地方（-y 模式下）
export class NeedsHuman extends Error {}

const clock = (ms: number) => `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const cost = (s: RunRef) => {
  const r = s as { costUsd?: number; costApiUsd?: number; unpricedModels?: string[] };
  if (!r.costUsd && !r.unpricedModels?.length) return '';
  const api = r.costApiUsd ?? 0;
  return [api > 0 || r.unpricedModels?.length ? `接口 $${api.toFixed(2)}${unpricedNote(r)}` : '', (r.costUsd ?? 0) - api > 0.005 ? `订阅折算 $${((r.costUsd ?? 0) - api).toFixed(2)}` : ''].filter(Boolean).join(' · ');
};

export class TerminalDesk implements Desk {
  // verbose：模型的每个动作都打印出来；yes：能自动定的都自动定
  private opts: { verbose?: boolean; yes?: boolean };
  constructor(opts: { verbose?: boolean; yes?: boolean } = {}) { this.opts = opts; }

  // 当前这一步的状态行
  private live?: { name: string; who: string; last: string; start: number; timer: NodeJS.Timeout; run: RunRef };
  private stageName = '';
  private get compact() { return tty && !this.opts.verbose; }

  private draw() {
    const l = this.live;
    if (!l) return;
    const cols = process.stdout.columns || 80;
    const head = `${c.teal('●')} ${c.bold(l.name)}  ${l.who}  ${clock(Date.now() - l.start)}${cost(l.run) ? `  ${cost(l.run)}` : ''}`;
    process.stdout.write(`\r\x1b[2K${head}${l.last ? c.dim(`  ${clip(l.last.replace(/\s+/g, ' '), Math.max(10, cols - 60))}`) : ''}`);
  }

  private begin(s: RunRef, name: string) {
    this.live = { name, who: '', last: '', start: Date.now(), run: s, timer: setInterval(() => this.draw(), 1000) };
    this.draw();
  }

  // 把状态行收成一行留在屏幕上
  private end() {
    const l = this.live;
    if (!l) return;
    clearInterval(l.timer);
    this.live = undefined;
    process.stdout.write(`\r\x1b[2K${c.green('✓')} ${l.name}  ${c.dim(`${l.who}  ${clock(Date.now() - l.start)}${cost(l.run) ? `  ${cost(l.run)}` : ''}`)}\n`);
  }

  enterStage(s: RunRef, stage: CardStage, subtitle: string, name?: string) {
    this.end();
    this.stageName = name ?? stage;
    // 状态行等模型真的开始干活再出现：只由人确认的步骤（合并）不需要
    if (!this.compact) title(`${this.stageName}　${subtitle}`);
  }

  async decide(s: RunRef, card: DecisionCard): Promise<Answer> {
    this.end();
    for (;;) {
      console.log('\n' + c.teal(`┌ ${card.title} ${'─'.repeat(Math.max(4, 56 - card.title.length * 2))}`));
      if (card.why) console.log(c.yellow(`需要确认的原因：${card.why}`));
      if (card.summary) console.log('\n' + card.summary);
      for (const a of card.artifacts) {
        if (a.kind === 'review' || a.kind === 'verify') console.log('\n' + (await readFile(a.md, 'utf8')));
        else if (a.kind === 'markdown' && tty) {
          // 文稿、方案直接摆出前面一段，全文在「查看」里
          const body = (await readFile(a.path, 'utf8').catch(() => '')).trimEnd();
          // 卡片说明里已经是这份内容了就不再摆一遍
          if (card.summary && body && card.summary.includes(body.slice(0, 200))) continue;
          const lines = body.split('\n');
          console.log('\n' + c.bold(a.label));
          console.log(lines.slice(0, PREVIEW_LINES).join('\n'));
          if (lines.length > PREVIEW_LINES) console.log(c.dim(`…（共 ${lines.length} 行，选「查看${a.label}」看全文）`));
        } else console.log(c.dim(`${a.label}：${a.path}`));
      }

      if (this.opts.yes) return this.autoAnswer(card);

      // 终端看不全的产出，提供「查看」选项
      const views = card.artifacts.filter((a) => a.kind === 'markdown' || a.kind === 'diff');
      const opts: Option[] = card.actions.map((a) => ({ key: a.key, label: a.label }));
      views.forEach((a, i) => opts.push({ key: `v${i + 1}`, label: `查看${a.label}` }));
      const k = await select(tty ? '怎么处理？' : card.title, opts);

      const view = k.startsWith('v') ? views[Number(k.slice(1)) - 1] : undefined;
      if (view && 'path' in view) { page(view.path); continue; }
      const act = card.actions.find((a) => a.key === k)!;
      // 可以顺手选一个原因，回车跳过
      let reason: string | undefined;
      if (act.reasons?.length) {
        const rk = await select('原因（留给以后的统计）', [...act.reasons.map((r, i) => ({ key: String(i + 1), label: r })), { key: '0', label: '跳过' }]);
        reason = rk === '0' ? undefined : act.reasons[Number(rk) - 1];
      }
      switch (act.input) {
        case 'edit':
          editFile(act.editPath!);
          return { key: k };
        case 'text':
          return { key: k, reason, text: await input(act.inputPrompt ?? '你的意见') };
        case 'issues': {
          // 终端里可以逐条勾选；不是终端时全部带上
          const issues = await multiSelect('选择要处理的问题', card.issues ?? []);
          return { key: k, issues, text: await input(act.inputPrompt ?? '补充意见（可留空）') };
        }
        case 'back': {
          const prev = card.backTo ?? [];
          const bk = await select('回退到哪一步？（该步骤及之后的产出会重新运行）', [
            ...prev.map((p, i) => ({ key: String(i + 1), label: card.stageNames?.[p] ?? p })),
            { key: 'x', label: '取消' },
          ]);
          if (bk === 'x') continue;
          return { key: k, stage: prev[Number(bk) - 1] };
        }
        default:
          return { key: k, reason };
      }
    }
  }

  // -y：能自动定的自动定。交付、模型请求执行命令、主笔喊停、流程特意叫人的地方，必须由人来
  private autoAnswer(card: DecisionCard): Answer {
    const has = (k: string) => card.actions.some((a) => a.key === k);
    const yes = card.actions.find((a) => a.key === 'y');
    const human = card.why || !yes || /无法按要求修复|执行这条命令|请求执行一条命令|预算上限/.test(card.title) || card.actions.some((a) => a.key === 'n');
    if (human) throw new NeedsHuman(`停在「${card.title}」：这一步需要你来决定。用 gavel resume 继续。`);
    // 复核没过：全部退回修复
    if (has('f') && /^仍然/.test(yes.label)) { console.log(c.dim('  → 自动退回修复')); return { key: 'f', issues: card.issues ?? [], text: '' }; }
    console.log(c.dim(`  → 自动选择：${yes.label}`));
    return { key: 'y' };
  }

  chatReply(_s: RunRef, text: string) {
    this.end();
    console.log('\n' + text + '\n');
  }

  async chatInput(_s: RunRef): Promise<string | null> {
    this.end();
    if (this.opts.yes) return null;
    if (!tty) {
      const msg = await askMultiline('你的回复（输入 /定 生成方向简报）');
      return msg.trim() === '/定' ? null : msg;
    }
    const msg = await input('你的回复', '回车发送 · 行末加 \\ 换行 · 直接回车表示方向已定');
    if (msg === '' || msg === '/定') {
      if (msg === '/定' || (await select('方向已经定了吗？', [{ key: 'y', label: '确定方向，生成简报' }, { key: 'n', label: '继续对话' }])) === 'y') return null;
      return this.chatInput(_s);
    }
    return msg;
  }

  progress(s: RunRef, ev: ProgressEvent) {
    if (this.compact) {
      if (!this.live) this.begin(s, this.stageName || ev.label);
      // start 事件的内容是「标签：模型」，取模型那一半
      if (ev.kind === 'start') this.live!.who = ev.text.split('：').slice(1).join('：') || ev.text;
      else this.live!.last = `${ev.kind === 'cmd' ? '$ ' : ev.kind === 'file' ? '改 ' : ''}${ev.text}`;
      this.draw();
      return;
    }
    const prefix = ev.kind === 'cmd' ? '$ ' : ev.kind === 'file' ? '改动 ' : '';
    console.log(c.dim(ev.kind === 'start' ? `  → ${ev.text}` : `  [${ev.label}] ${prefix}${ev.text}`));
  }

  notice(_s: RunRef, level: NoticeLevel, text: string) {
    // 状态行正在刷新时，先把这一行让出来，提示打完再接着刷
    if (this.live) process.stdout.write('\r\x1b[2K');
    console.log(NOTICE_COLOR[level](`  ${text}`));
    this.draw();
  }

  // 运行结束或中断时收尾
  finish() { this.end(); }
}
