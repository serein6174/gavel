import { useState } from 'react';

interface Verify {
  verdict: 'pass' | 'fail';
  summary: string;
  items: { id: string; title: string; status: 'pass' | 'issue' | 'fail' | 'manual'; evidence: string }[];
  issues: string[];
}

// manual：复核没法验证、要人来确认的项
const MARK = { pass: ['✓', 'text-accent'], issue: ['!', 'text-warn'], fail: ['✗', 'text-bad'], manual: ['☐', 'text-ink'] } as const;

export function VerifyView({ data }: { data: Verify }) {
  const [open, setOpen] = useState<string | null>(null);
  const count = (st: string) => data.items.filter((i) => i.status === st).length;
  const pass = data.verdict === 'pass';
  return (
    <div className="space-y-5">
      <div className={`rounded-lg border px-4 py-3 ${pass ? 'border-accent-dim/60 bg-accent-dim/15' : 'border-bad/40 bg-bad/10'}`}>
        <div className="flex items-center gap-3">
          <span className={`text-xl font-semibold ${pass ? 'text-accent' : 'text-bad'}`}>{pass ? '复核通过' : '复核不通过'}</span>
          <span className="ml-auto text-xs text-mute">
            <span className="text-accent">✓ {count('pass')}</span>　<span className="text-warn">! {count('issue')}</span>　<span className="text-bad">✗ {count('fail')}</span>{count('manual') > 0 && <>　<span className="text-ink">☐ 待你验收 {count('manual')}</span></>}
          </span>
        </div>
        <p className="mt-2 text-sm leading-relaxed">{data.summary}</p>
      </div>
      <div className="divide-y divide-line rounded-lg border border-line">
        {data.items.map((it) => {
          const [m, color] = MARK[it.status] ?? ['?', 'text-mute'];
          const isOpen = open === it.id;
          return (
            <div key={it.id}>
              <button className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-panel2" onClick={() => setOpen(isOpen ? null : it.id)}>
                <span className={`w-4 font-bold ${color}`}>{m}</span>
                <span className="w-10 shrink-0 font-mono text-xs text-mute">{it.id}</span>
                <span className="min-w-0 flex-1 truncate">{it.title}</span>
                <span className="text-xs text-mute">{isOpen ? '收起' : '证据'}</span>
              </button>
              {isOpen && <div className="whitespace-pre-wrap px-4 pb-3 pl-[4.25rem] font-mono text-xs leading-relaxed text-mute">{it.evidence}</div>}
            </div>
          );
        })}
      </div>
      {data.issues.length > 0 && (
        <div>
          <div className="mb-1.5 text-xs text-mute">待修复</div>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            {data.issues.map((x, i) => <li key={i}>{x}</li>)}
          </ol>
        </div>
      )}
    </div>
  );
}
