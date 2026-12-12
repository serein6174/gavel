// 顺便问一句：等模型干活的时候，可以另外问点什么。回答来自一个单独的只读会话，不打断、也不影响正在跑的流程。
import { useEffect, useRef, useState } from 'react';
import type { RunView } from '../../../src/view.ts';
import { api } from '../api.ts';
import { Markdown } from './Markdown.tsx';

const IDEAS = ['现在这一步大概在做什么？', '这个需求有什么容易漏掉的地方？', '等会儿拍板时我该重点看什么？'];

export function Btw({ run, roomy = false }: { run: RunView; roomy?: boolean }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const bottom = useRef<HTMLDivElement>(null);
  const list = run.btw ?? [];
  const busy = list.some((m) => !m.a && !m.error);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }); }, [list.length, busy]);

  const ask = async (q: string) => {
    if (!q.trim() || busy) return;
    setText('');
    setError('');
    // 主进程是老版本时还没有这个功能
    if (!api.btw) return setError('重启应用之后才能用');
    api.btw(run.id, q).catch((e) => setError(String(e?.message ?? e)));
  };

  return (
    <div className="flex h-full flex-col">
      <div className={`min-h-0 flex-1 space-y-3 overflow-y-auto ${roomy ? 'p-5' : 'p-3'}`}>
        {!list.length && (
          <div className={`text-mute ${roomy ? 'mx-auto max-w-md pt-10 text-center text-sm' : 'text-xs'}`}>
            <p>等的时候可以顺便问一句。回答来自另一个只读的会话，不会打断正在干活的模型，也不会改动这次运行的任何东西。</p>
            <div className={`mt-3 flex flex-wrap gap-2 ${roomy ? 'justify-center' : ''}`}>
              {IDEAS.map((q) => <button key={q} className="rounded-full border border-line px-3 py-1 text-xs hover:border-accent-dim hover:text-ink" onClick={() => ask(q)}>{q}</button>)}
            </div>
          </div>
        )}
        {list.map((m, i) => (
          <div key={i} className="space-y-2">
            <div className="flex justify-end"><div className="max-w-[90%] whitespace-pre-wrap rounded-lg bg-accent-dim/60 px-3 py-2 text-sm">{m.q}</div></div>
            {m.a ? <div className="rounded-lg bg-panel2 px-4 py-2.5"><Markdown text={m.a} /><div className="mt-1 text-[10px] text-mute">{m.model} 答</div></div>
              : m.error ? <div className="rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-xs text-bad">{m.error}</div>
              : <div className="pulse text-xs text-mute">{m.model} 在看…</div>}
          </div>
        ))}
        <div ref={bottom} />
      </div>
      {error && <div className="px-3 pb-1 text-xs text-bad">{error}</div>}
      <div className="flex shrink-0 gap-2 border-t border-line p-2.5">
        <input aria-label="顺便问一句" className="min-w-0 flex-1 rounded-md border border-line bg-bg px-3 py-1.5 text-sm outline-none focus:border-accent-dim" placeholder="顺便问一句…（回车发送）"
          value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) ask(text); }} />
        <button className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-bg disabled:opacity-40" disabled={busy || !text.trim()} onClick={() => ask(text)}>问</button>
      </div>
    </div>
  );
}
