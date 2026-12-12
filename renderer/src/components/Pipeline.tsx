import type { RunView } from '../../../src/view.ts';
import { STAGES, STAGE_DESC, STAGE_NAMES } from '../api.ts';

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

export function Pipeline({ run, viewing, onView }: { run: RunView; viewing?: string; onView?: (stage: string) => void }) {
  const cur = run.stage === 'done' ? STAGES.length : (STAGES as readonly string[]).indexOf(run.stage);
  return (
    <div className="border-b border-line px-6 pb-4 pt-2">
      <div className="grid grid-cols-5">
        {STAGES.map((st, i) => {
          const state = i < cur ? 'done' : i === cur ? 'active' : 'todo';
          const cubes = st === 'plan' ? 2 : 1;
          // 已经过的阶段可以点开查看当时的产出
          const clickable = i < cur || (i === cur && !!run.card);
          return (
            <div key={st} onClick={() => clickable && onView?.(st)} title={clickable ? '查看这一步的产出' : undefined}
              className={`flex flex-col items-center gap-1.5 rounded-lg py-1 ${clickable ? 'cursor-pointer hover:bg-panel2' : ''} ${viewing === st ? 'bg-panel2 ring-1 ring-accent-dim' : ''}`}>
              <div className={`text-sm font-semibold ${state === 'todo' ? 'text-mute' : 'text-ink'}`}>
                <span className="mr-1.5 text-accent">0{i + 1}</span>
                {STAGE_NAMES[st]}
              </div>
              <div className="flex items-center gap-1">
                {st === 'brief' && (
                  <span className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ${state === 'todo' ? 'bg-line text-mute' : 'bg-accent text-bg'}`}>我</span>
                )}
                {Array.from({ length: cubes }, (_, k) => <Cube key={k} state={state} />)}
              </div>
              <div className="text-xs text-mute">{STAGE_DESC[st]}</div>
            </div>
          );
        })}
      </div>
      {/* 拍板时间线 */}
      <div className="relative mt-3 grid grid-cols-5">
        <div className="absolute left-[10%] right-[10%] top-[5px] h-px bg-line" />
        <div className="absolute left-[10%] top-[5px] h-px bg-accent transition-all" style={{ width: `${Math.min(cur, 4) * 20}%` }} />
        {STAGES.map((st, i) => {
          const passed = i < cur;
          const waiting = i === cur && (run.status === 'waiting' || run.status === 'chat');
          return (
            <div key={st} className="relative flex flex-col items-center">
              <span className={`h-[11px] w-[11px] ${passed ? 'bg-accent' : waiting ? 'pulse bg-accent' : 'bg-line'}`} />
              <span className={`mt-1 text-xs ${passed || waiting ? 'text-accent' : 'text-mute'}`}>{waiting ? '等你拍板' : '拍板'}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
