// 流程图：按模板的结构画出每一步和它们的先后，循环画成把几步圈起来、带一条回头线的框。
// 只读，由模板算出来，不能拖。运行时在同一张图上显示每一步的状态。
import { useLayoutEffect, useRef, useState } from 'react';
import type { OutlineNode, RunStatus, StageView } from '../../../src/view.ts';

type Stage = Extract<OutlineNode, { type: 'stage' }>;
type Loop = Extract<OutlineNode, { type: 'loop' }>;

// 运行时的情况。只看模板时不传
export interface FlowLive {
  stages: StageView[];
  current: string;
  status: RunStatus;
  // 角色 → 模型
  roles: Record<string, string>;
  viewing?: string;
  onView?: (id: string) => void;
}

// 每种步骤一个字的标记，和它做的事
const KIND: Record<string, { mark: string; text: string }> = {
  chat: { mark: '聊', text: '和你对话' },
  parallel: { mark: '并', text: '各出一份' },
  judge: { mark: '评', text: '匿名比较' },
  execute: { mark: '写', text: '动手改' },
  verify: { mark: '核', text: '逐项复核' },
  run: { mark: '>_', text: '跑命令' },
  deliver: { mark: '交', text: '交付' },
};
const GATE: Record<string, string> = { always: '每次拍板', 'on-issue': '出状况才叫你', auto: '自动' };
// 模型按厂商上色：一眼看出相邻两步是不是同一家
const MODEL_COLOR: Record<string, string> = { claude: 'text-[#e8a87c] border-[#e8a87c]/40', codex: 'text-[#7cc4e8] border-[#7cc4e8]/40' };
const modelColor = (m: string) => MODEL_COLOR[m] ?? 'text-[#b79cf0] border-[#b79cf0]/40';

function GateMark({ gate, on }: { gate: string; on: boolean }) {
  // 实心方块：每次拍板；空心方块：出状况才叫；小圆点：自动
  if (gate === 'auto') return <span className={`inline-block h-1.5 w-1.5 rounded-full ${on ? 'bg-accent' : 'bg-mute'}`} />;
  if (gate === 'on-issue') return <span className={`inline-block h-2.5 w-2.5 border ${on ? 'border-accent' : 'border-mute'}`} />;
  return <span className={`inline-block h-2.5 w-2.5 ${on ? 'bg-accent' : 'bg-mute'}`} />;
}

function Arrow({ lit }: { lit: boolean }) {
  return (
    <div className="flex shrink-0 items-center self-center" aria-hidden>
      <span className={`h-px w-4 ${lit ? 'bg-accent' : 'bg-line'}`} />
      <span className={`h-0 w-0 border-y-4 border-l-[6px] border-y-transparent ${lit ? 'border-l-accent' : 'border-l-line'}`} />
    </div>
  );
}

function StageCard({ n, index, live }: { n: Stage; index: number; live?: FlowLive }) {
  const kind = KIND[n.kind] ?? { mark: '?', text: n.kind };
  const view = live?.stages.find((s) => s.id === n.id);
  const status = view?.status;
  const isCurrent = live?.current === n.id;
  const waiting = isCurrent && (live?.status === 'waiting' || live?.status === 'chat');
  const running = isCurrent && live?.status === 'running';
  const done = status === 'final';
  const clickable = !!live?.onView && n.kind !== 'deliver' && (status === 'final' || status === 'stale' || status === 'awaiting');
  const dim = !!live && !done && !isCurrent && status !== 'stale';

  const border = waiting ? 'border-accent shadow-[0_0_0_1px_var(--color-accent)]'
    : running ? 'border-accent/70 pulse'
    : done ? 'border-accent-dim'
    : status === 'stale' ? 'border-dashed border-warn/60'
    : n.kind === 'execute' && !live ? 'border-warn/40'
    : 'border-line';
  const state = waiting ? (live?.status === 'chat' ? '等你回复' : '等你拍板') : running ? '进行中…' : done ? '已定' : status === 'stale' ? '要重跑' : '';

  return (
    <div data-stage={n.id} title={clickable ? '查看这一步的产出' : undefined} onClick={() => clickable && live!.onView!(n.id)}
      className={`flex w-[138px] shrink-0 flex-col rounded-lg border bg-panel p-2.5 transition ${border} ${dim ? 'opacity-55' : ''} ${clickable ? 'cursor-pointer hover:bg-panel2' : ''} ${live?.viewing === n.id ? 'bg-panel2 ring-1 ring-accent-dim' : ''}`}>
      <div className="flex items-center gap-2">
        <span className={`flex h-6 min-w-6 items-center justify-center rounded px-1 text-xs font-bold ${done || isCurrent || !live ? 'bg-accent-dim/60 text-accent' : 'bg-line text-mute'} ${n.kind === 'run' ? 'font-mono' : ''}`}>{kind.mark}</span>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold leading-tight"><span className="mr-1 text-xs font-normal text-mute">{String(index).padStart(2, '0')}</span>{n.name}</div>
          <div className="text-[11px] leading-tight text-mute">{kind.text}{n.kind === 'execute' ? ' · 能改文件' : ''}</div>
        </div>
      </div>

      {/* 谁来做。几个模型各出一份时一行一个，中间用虚线隔开：它们互相看不到 */}
      <div className="mt-2 flex-1 space-y-1">
        {n.human && <div className="flex items-center gap-1.5 text-xs"><span className="rounded-full bg-accent px-1.5 font-bold text-bg">我</span>{n.kind === 'deliver' && <span className="text-mute">你来决定</span>}</div>}
        {n.roles.map((r, i) => {
          const model = live?.roles[n.roleIds[i]];
          return (
            <div key={i} className={`flex items-center justify-between gap-1 text-xs ${n.kind === 'parallel' && i > 0 ? 'border-t border-dashed border-line pt-1' : ''}`}>
              <span className="truncate">{r}</span>
              {model && <span className={`shrink-0 rounded border px-1 text-[10px] ${modelColor(model)}`}>{model}</span>}
            </div>
          );
        })}
        {n.note && <div className="truncate font-mono text-[10px] text-mute" title={n.note}>{n.note}</div>}
      </div>

      <div className="mt-2 flex items-center gap-1.5 border-t border-line pt-1.5 text-[11px] text-mute">
        <GateMark gate={n.gate} on={done || waiting} />
        <span className="truncate">{GATE[n.gate] ?? n.gate}</span>
        {state && <span className={`ml-auto shrink-0 ${status === 'stale' ? 'text-warn' : 'text-accent'}`}>{state}</span>}
      </div>
    </div>
  );
}

// 循环：把几步圈起来，下面画一条回头线，从最后一步指回要重做的那一步
function LoopBox({ n, children }: { n: Loop; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const base = el.getBoundingClientRect();
      const stages = [...el.querySelectorAll<HTMLElement>('[data-stage]')];
      const target = stages.find((s) => s.dataset.stage === n.backTo) ?? stages[0];
      const last = stages.at(-1);
      if (!target || !last) return;
      const center = (x: HTMLElement) => { const r = x.getBoundingClientRect(); return r.left + r.width / 2 - base.left; };
      setLine({ left: center(target), width: Math.max(0, center(last) - center(target)) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [n.backTo, n.children.length]);
  const names = new Map<string, string>();
  const collect = (ns: OutlineNode[]) => ns.forEach((c) => (c.type === 'stage' ? names.set(c.id, c.name) : collect(c.children)));
  collect(n.children);
  return (
    <div ref={box} data-loop={n.id} className="relative shrink-0 rounded-xl border border-dashed border-accent-dim/70 px-3 pb-7 pt-7">
      <div className="absolute left-3 top-1.5 flex items-center gap-2 whitespace-nowrap text-[11px]">
        <span className="text-accent">↻ {n.name}</span>
        <span className="text-mute">不通过就回到「{names.get(n.backTo) ?? n.backTo}」，最多 {n.max} 轮</span>
      </div>
      <div className="flex items-center">{children}</div>
      {line && line.width > 0 && (
        <div className="pointer-events-none absolute bottom-2 h-3 rounded-b-lg border-x border-b border-dashed border-accent-dim" style={{ left: line.left, width: line.width }} aria-hidden>
          <span className="absolute -left-[4.5px] -top-[5px] h-0 w-0 border-x-4 border-b-[6px] border-x-transparent border-b-accent-dim" />
        </div>
      )}
    </div>
  );
}

export function Flow({ outline, live, className = '' }: { outline: OutlineNode[]; live?: FlowLive; className?: string }) {
  let count = 0;
  const done = (id: string) => live?.stages.find((s) => s.id === id)?.status === 'final';
  // 一个节点里最后那一步：箭头亮不亮看它走完没有
  const lastId = (n: OutlineNode): string => (n.type === 'stage' ? n.id : lastId(n.children.at(-1)!));
  const render = (nodes: OutlineNode[]): React.ReactNode =>
    nodes.map((n, i) => (
      <div key={n.id} className="flex items-center">
        {i > 0 && <Arrow lit={done(lastId(nodes[i - 1]))} />}
        {n.type === 'stage' ? <StageCard n={n} index={++count} live={live} /> : <LoopBox n={n}>{render(n.children)}</LoopBox>}
      </div>
    ));
  if (!outline.length) return null;
  return (
    <div className={`overflow-x-auto ${className}`}>
      <div className="mx-auto flex w-max items-center px-1 py-1">{render(outline)}</div>
    </div>
  );
}
