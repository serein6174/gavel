import { useEffect, useRef, useState } from 'react';
import type { RunView } from '../../../src/view.ts';
import { api } from '../api.ts';
import { Markdown } from './Markdown.tsx';

export function ChatPanel({ run }: { run: RunView }) {
  const [text, setText] = useState('');
  const bottom = useRef<HTMLDivElement>(null);
  const ready = run.status === 'chat';
  // 运行停着（应用重启过、出过错）：模型并没有在回复，要先把运行接上
  const stopped = run.status === 'paused' || run.status === 'error';

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }); }, [run.chat.length, run.status]);

  const send = (t: string | null) => {
    if (!ready) return;
    if (t !== null && !t.trim()) return;
    api.chat(run.id, t);
    setText('');
  };

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
        {run.chat.map((m, i) => (
          <div key={i} className={`flex ${m.who === 'me' ? 'justify-end' : ''}`}>
            {m.who === 'me'
              ? <div className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-accent-dim/60 px-4 py-2.5 text-sm leading-relaxed">{m.text}</div>
              : <div className="max-w-[92%] rounded-lg bg-panel2 px-5 py-3"><Markdown text={m.text} /></div>}
          </div>
        ))}
        {!ready && run.status === 'running' && <div className="pulse text-sm text-mute">模型思考中…</div>}
        <div ref={bottom} />
      </div>
      {stopped && (
        <div className="flex items-center gap-3 border-t border-warn/40 bg-warn/10 px-4 py-2.5 text-sm text-warn">
          <span className="min-w-0 flex-1">{run.status === 'error' ? '上一次出错中断了，对话还没接上。' : '这次运行停着，对话还没接上（比如应用重启过）。'}之前聊的内容都在。</span>
          <button className="shrink-0 rounded-md bg-accent px-3 py-1.5 font-medium text-bg hover:brightness-110" onClick={() => api.resume(run.id)}>接着聊</button>
        </div>
      )}
      <div className="border-t border-line p-3">
        <textarea
          className="h-24 w-full resize-none rounded-md border border-line bg-bg p-3 text-sm outline-none focus:border-accent-dim disabled:opacity-50"
          placeholder={ready ? '回复模型…（⌘↩ 发送）' : stopped ? '先点上面的「接着聊」' : '等模型回复…'}
          disabled={!ready}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && e.metaKey) send(text); }}
        />
        <div className="mt-2 flex justify-end gap-2">
          <button className="rounded-md border border-accent-dim px-3 py-1.5 text-sm text-accent hover:bg-accent-dim/30 disabled:opacity-40" disabled={!ready} onClick={() => send(null)}>
            定方向，生成简报
          </button>
          <button className="rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-bg hover:brightness-110 disabled:opacity-40" disabled={!ready || !text.trim()} onClick={() => send(text)}>
            发送
          </button>
        </div>
      </div>
    </div>
  );
}
