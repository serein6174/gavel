// 终端拍板台：命令行版的全部交互。
import { readFile } from 'node:fs/promises';
import type { Answer, CardStage, DecisionCard, Desk, NoticeLevel, ProgressEvent, RunRef } from './desk.ts';
import { askMultiline, c, choose, editFile, page, title, type Option } from './ui.ts';

const NOTICE_COLOR: Record<NoticeLevel, (s: string) => string> = { info: c.dim, warn: c.yellow, ok: c.green, error: c.red };

export class TerminalDesk implements Desk {
  enterStage(_s: RunRef, stage: CardStage, subtitle: string, name?: string) {
    title(`${name ?? stage}　${subtitle}`);
  }

  async decide(_s: RunRef, card: DecisionCard): Promise<Answer> {
    for (;;) {
      if (card.why) console.log('\n' + c.yellow(`需要确认的原因：${card.why}`));
      if (card.summary) console.log('\n' + card.summary);
      for (const a of card.artifacts) {
        if (a.kind === 'review' || a.kind === 'verify') console.log('\n' + (await readFile(a.md, 'utf8')));
        else console.log(c.dim(`${a.label}：${a.path}`));
      }
      // 终端看不全的产出，提供「查看」选项
      const views = card.artifacts.filter((a) => a.kind === 'markdown' || a.kind === 'diff');
      const opts: Option[] = card.actions.map((a) => ({ key: a.key, label: a.label }));
      views.forEach((a, i) => opts.push({ key: `v${i + 1}`, label: `查看${a.label}` }));
      const k = await choose(card.title, opts);

      const view = k.startsWith('v') ? views[Number(k.slice(1)) - 1] : undefined;
      if (view && 'path' in view) { page(view.path); continue; }
      const act = card.actions.find((a) => a.key === k)!;
      // 可以顺手选一个原因，回车跳过
      let reason: string | undefined;
      if (act.reasons?.length) {
        const rk = await choose('原因（留给以后的统计）', [...act.reasons.map((r, i) => ({ key: String(i + 1), label: r })), { key: '0', label: '跳过' }]);
        reason = rk === '0' ? undefined : act.reasons[Number(rk) - 1];
      }
      switch (act.input) {
        case 'edit':
          editFile(act.editPath!);
          return { key: k };
        case 'text':
          return { key: k, reason, text: await askMultiline(act.inputPrompt ?? '你的意见') };
        case 'issues':
          // 终端不逐条挑选，全部带上，可补充意见
          return { key: k, issues: card.issues ?? [], text: await askMultiline(act.inputPrompt ?? '补充意见（可留空）') };
        case 'back': {
          const prev = card.backTo ?? [];
          const bk = await choose('回退到哪一步？（该步骤及之后的产出会重新运行）', [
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

  chatReply(_s: RunRef, text: string) {
    console.log('\n' + text + '\n');
  }

  async chatInput(_s: RunRef): Promise<string | null> {
    const msg = await askMultiline('你的回复（输入 /定 生成方向简报）');
    return msg.trim() === '/定' ? null : msg;
  }

  progress(_s: RunRef, ev: ProgressEvent) {
    const prefix = ev.kind === 'cmd' ? '$ ' : ev.kind === 'file' ? '改动 ' : '';
    console.log(c.dim(ev.kind === 'start' ? `  → ${ev.text}` : `  [${ev.label}] ${prefix}${ev.text}`));
  }

  notice(_s: RunRef, level: NoticeLevel, text: string) {
    console.log(NOTICE_COLOR[level](`  ${text}`));
  }
}
