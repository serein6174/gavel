import { useEffect, useRef } from 'react';
import type { RunView } from '../../../src/view.ts';

const ICON: Record<string, string> = { start: '▶', tool: '·', cmd: '$', file: '✎', text: '›' };
const NOTICE: Record<string, string> = { info: 'text-mute', warn: 'text-warn', ok: 'text-accent', error: 'text-bad' };

export function LogPanel({ run }: { run: RunView }) {
  const box = useRef<HTMLDivElement>(null);
  // 默认跟随到底部；用户往上翻就停止跟随，翻回底部再恢复
  const follow = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [run.log.at(-1)?.at, run.notices.length]);

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-line px-4 py-2.5 text-xs font-medium text-mute">实时进度</div>
      <div ref={box} onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }} className="min-h-0 flex-1 space-y-1 overflow-y-auto p-3 font-mono text-[11px] leading-relaxed">
        {run.log.length === 0 && <div className="text-mute">暂无</div>}
        {run.log.map((e, i) => (
          <div key={i} className={`flex gap-2 ${e.kind === 'start' ? 'mt-2 text-accent' : e.kind === 'text' ? 'text-ink/80' : 'text-mute'}`}>
            <span className="w-14 shrink-0 truncate opacity-60">{e.label}</span>
            <span className="shrink-0">{ICON[e.kind]}</span>
            <span className="min-w-0 break-words">{e.text}</span>
          </div>
        ))}
        {run.notices.map((n, i) => (
          <div key={`n${i}`} className={NOTICE[n.level]}>! {n.text}</div>
        ))}
      </div>
    </div>
  );
}
