import { useMemo, useState } from 'react';
import { Diff, Hunk, parseDiff } from 'react-diff-view';
import 'react-diff-view/style/index.css';

export function DiffView({ patch }: { patch: string }) {
  const files = useMemo(() => {
    if (!patch.trim()) return [];
    try { return parseDiff(patch, { nearbySequences: 'zip' }).filter((f) => Array.isArray(f.hunks)); } catch { return []; }
  }, [patch]);
  const [sel, setSel] = useState(0);
  if (!files.length) return <div className="p-6 text-sm text-mute">没有代码改动</div>;
  const stat = (f: (typeof files)[number]) => {
    let add = 0, del = 0;
    for (const h of f.hunks) for (const c of h.changes) c.type === 'insert' ? add++ : c.type === 'delete' && del++;
    return { add, del };
  };
  const f = files[Math.min(sel, files.length - 1)];
  const name = (x: typeof f) => (x.type === 'delete' ? x.oldPath : x.newPath);
  return (
    <div className="flex h-full min-h-0">
      <div className="w-56 shrink-0 overflow-y-auto border-r border-line py-1">
        {files.map((x, i) => {
          const s = stat(x);
          return (
            <button key={i} className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs ${i === sel ? 'bg-panel2 text-ink' : 'text-mute hover:bg-panel2'}`} onClick={() => setSel(i)}>
              <span className="min-w-0 flex-1 truncate font-mono" title={name(x)}>{name(x)}</span>
              <span className="text-accent">+{s.add}</span>
              <span className="text-bad">−{s.del}</span>
            </button>
          );
        })}
      </div>
      <div className="diff min-w-0 flex-1 overflow-auto">
        <div className="sticky top-0 z-10 border-b border-line bg-panel px-3 py-1.5 font-mono text-xs text-mute">
          {f.type === 'add' ? '新增 ' : f.type === 'delete' ? '删除 ' : f.type === 'rename' ? `${f.oldPath} → ` : ''}{name(f)}
        </div>
        <Diff viewType="split" diffType={f.type} hunks={f.hunks}>
          {(hunks) => hunks.map((h) => <Hunk key={h.content} hunk={h} />)}
        </Diff>
      </div>
    </div>
  );
}
