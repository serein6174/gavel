import type { RunView } from '../../../src/view.ts';

function Cube({ state }: { state: 'done' | 'active' | 'todo' }) {
  const [top, left, right] =
    state === 'todo' ? ['#2a3535', '#1c2626', '#222e2e'] : state === 'done' ? ['#3f8f86', '#24605a', '#2f7770'] : ['#a6ece3', '#3fa79b', '#6fd0c4'];
  return (
    <svg viewBox="0 0 40 40" className={`h-9 w-9 ${state === 'active' ? 'pulse' : ''}`}>
      <polygon points="20,4 36,12 20,20 4,12" fill={top} />
      <polygon points="4,12 20,20 20,37 4,29" fill={left} />
      <polygon points="36,12 20,20 20,37 36,29" fill={right} />
    </svg>
  );
}

// 流程的积木由模板决定，这里只按顺序画出来
export function Pipeline({ run, viewing, onView }: { run: RunView; viewing?: string; onView?: (stage: string) => void }) {
  const n = run.stages.length;
  if (!n) return null;
  const cur = run.stage === 'done' ? n : run.stages.findIndex((s) => s.id === run.stage);
  const cols = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` };
  // 时间线两端各留半格，正好对着第一块和最后一块积木的中心
  const edge = `${50 / n}%`;
  return (
    <div className="border-b border-line px-6 pb-4 pt-2">
      <div className="grid" style={cols}>
        {run.stages.map((st, i) => {
          const state = st.status === 'final' ? 'done' : i === cur ? 'active' : 'todo';
          // 有过产出的阶段可以点开查看
          const clickable = st.kind !== 'deliver' && (st.status === 'final' || st.status === 'stale' || st.status === 'awaiting');
          return (
            <div key={st.id} onClick={() => clickable && onView?.(st.id)} title={clickable ? '查看这一步的产出' : undefined}
              className={`flex flex-col items-center gap-1.5 rounded-lg py-1 ${clickable ? 'cursor-pointer hover:bg-panel2' : ''} ${viewing === st.id ? 'bg-panel2 ring-1 ring-accent-dim' : ''}`}>
              <div className={`text-sm font-semibold ${state === 'todo' ? 'text-mute' : 'text-ink'}`}>
                <span className="mr-1.5 text-accent">{String(i + 1).padStart(2, '0')}</span>
                {st.name}
              </div>
              <div className="flex h-9 items-center gap-1">
                {st.human && (
                  <span className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ${state === 'todo' ? 'bg-line text-mute' : 'bg-accent text-bg'}`}>我</span>
                )}
                {Array.from({ length: st.models }, (_, k) => <Cube key={k} state={state} />)}
                {st.kind === 'run' && (
                  <span className={`flex h-7 items-center rounded border px-1.5 font-mono text-xs ${state === 'todo' ? 'border-line text-mute' : 'border-accent-dim text-accent'}`}>&gt;_</span>
                )}
              </div>
              <div className="text-xs text-mute">{st.status === 'stale' ? '上游变了，要重跑' : st.desc}</div>
            </div>
          );
        })}
      </div>
      {/* 拍板时间线 */}
      <div className="relative mt-3 grid" style={cols}>
        <div className="absolute top-[5px] h-px bg-line" style={{ left: edge, right: edge }} />
        <div className="absolute top-[5px] h-px bg-accent transition-all" style={{ left: edge, width: `${(Math.min(Math.max(cur, 0), n - 1) * 100) / n}%` }} />
        {run.stages.map((st, i) => {
          const passed = st.status === 'final';
          const waiting = i === cur && (run.status === 'waiting' || run.status === 'chat');
          return (
            <div key={st.id} className="relative flex flex-col items-center">
              {/* 每次都拍板是实心方块；出状况才叫是空心方块；自动是小圆点 */}
              {st.gate === 'auto' && !waiting
                ? <span className={`mt-[3px] h-[5px] w-[5px] rounded-full ${passed ? 'bg-accent' : 'bg-line'}`} />
                : <span className={`h-[11px] w-[11px] ${st.gate === 'on-issue' && !waiting ? `border bg-bg ${passed ? 'border-accent' : 'border-line'}` : passed ? 'bg-accent' : waiting ? 'pulse bg-accent' : 'bg-line'}`} />}
              <span className={`mt-1 text-xs ${passed || waiting ? 'text-accent' : 'text-mute'}`}>{waiting ? '等你拍板' : st.gate === 'auto' ? '自动' : st.gate === 'on-issue' ? '出状况才叫' : '拍板'}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
