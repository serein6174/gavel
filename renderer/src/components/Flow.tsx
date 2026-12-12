// 流程图：顶上细细的一条，只说结构和走到哪了。每一步一个小框，循环用虚线圈起来。
// 只读，由模板算出来。新建运行时可以直接在图上给每个角色选模型。
import type { OutlineNode, RunStatus, StageView } from '../../../src/view.ts';

type Stage = Extract<OutlineNode, { type: 'stage' }>;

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

// 新建运行时：在图上选模型
export interface FlowPick {
  roles: Record<string, string>;
  models: { name: string; tools: boolean }[];
  onPick: (role: string, model: string) => void;
}

const GATE: Record<string, string> = { always: '', 'on-issue': '有问题才叫你', auto: '自动' };

function StageBox({ n, live, pick }: { n: Stage; live?: FlowLive; pick?: FlowPick }) {
  const view = live?.stages.find((s) => s.id === n.id);
  const status = view?.status;
  const isCurrent = live?.current === n.id;
  const waiting = isCurrent && (live?.status === 'waiting' || live?.status === 'chat');
  const running = isCurrent && live?.status === 'running';
  const done = status === 'final';
  const todo = !!live && !done && !isCurrent && status !== 'stale';
  const clickable = !!live?.onView && n.kind !== 'deliver' && (status === 'final' || status === 'stale' || status === 'awaiting' || isCurrent);

  // 谁来做：运行时写模型名，只看模板时写角色名
  const names = n.roleIds.map((r, i) => live?.roles[r] ?? n.roles[i]);
  const who = n.kind === 'run' ? '' : n.kind === 'deliver' ? '你'
    : n.kind === 'chat' ? `你 + ${names[0] ?? ''}`
    : names.join(n.kind === 'parallel' ? ' ∥ ' : '、');
  const gate = status === 'stale' ? '要重跑' : waiting ? (live?.status === 'chat' ? '等你回复' : '等你') : GATE[n.gate];
  const sub = [who, n.kind === 'execute' && !live ? '能改文件' : '', gate].filter(Boolean).join(' · ');

  return (
    <div data-stage={n.id} title={clickable ? '查看这一步的产出' : undefined} onClick={() => clickable && live!.onView!(n.id)}
      className={`min-w-[88px] shrink-0 rounded-lg border bg-bg px-2.5 py-1.5 transition
        ${isCurrent ? 'border-ink shadow-[0_0_0_1px_var(--color-ink)]' : status === 'stale' ? 'border-dashed border-warn' : todo ? 'border-line' : 'border-accent-dim'}
        ${clickable ? 'cursor-pointer hover:bg-panel2' : ''} ${live?.viewing === n.id ? 'bg-panel2' : ''}`}>
      <div className={`flex items-center gap-1.5 whitespace-nowrap text-[13px] ${todo ? 'text-mute' : 'font-medium'}`}>
        {live && <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${waiting ? 'bg-warn' : running ? 'pulse bg-go' : 'bg-faint'}`} />}
        {n.name}
        {done && <span className="text-[11px] font-normal text-mute">✓</span>}
      </div>
      {n.kind === 'run' && n.note && <div className={`max-w-[150px] truncate font-mono text-[11px] ${todo ? 'text-faint' : 'text-mute'}`} title={n.note}>{n.note}</div>}
      {pick && n.roleIds.length > 0 ? (
        <div className="mt-0.5 space-y-0.5">
          {n.roleIds.map((r, i) => (
            <label key={r} className="flex items-center gap-1 text-[11.5px] text-mute">
              {n.roleIds.length > 1 && <span className="shrink-0">{n.roles[i]}</span>}
              <select data-role-select={r} aria-label={n.roles[i]} className="min-w-0 max-w-[96px] cursor-pointer truncate bg-transparent text-ink outline-none" value={pick.roles[r] ?? ''} onChange={(e) => pick.onPick(r, e.target.value)}>
                {pick.models.map((m) => <option key={m.name} value={m.name}>{m.name}{m.tools ? '' : '（接口）'}</option>)}
              </select>
            </label>
          ))}
          {GATE[n.gate] && <div className="text-[11.5px] text-mute">{GATE[n.gate]}</div>}
        </div>
      ) : sub && <div className={`whitespace-nowrap text-[11.5px] ${todo ? 'text-faint' : waiting ? 'text-warn' : 'text-mute'} ${live ? 'pl-[13px]' : ''}`}>{sub}</div>}
    </div>
  );
}

const Line = () => (
  <span className="relative h-px w-4 shrink-0 bg-accent-dim" aria-hidden>
    <span className="absolute -top-[3px] right-0 h-1.5 w-1.5 rotate-45 border-r border-t border-accent-dim" />
  </span>
);

// tone：图画在什么底色上，循环的说明文字要用同样的底色盖住虚线
export function Flow({ outline, live, pick, tone = 'bg', className = '' }: { outline: OutlineNode[]; live?: FlowLive; pick?: FlowPick; tone?: 'bg' | 'soft'; className?: string }) {
  const names = new Map<string, string>();
  const collect = (ns: OutlineNode[]) => ns.forEach((c) => (c.type === 'stage' ? names.set(c.id, c.name) : collect(c.children)));
  collect(outline);
  const render = (nodes: OutlineNode[]): React.ReactNode =>
    nodes.map((n, i) => (
      <div key={n.id} className="flex items-center">
        {i > 0 && <Line />}
        {n.type === 'stage' ? <StageBox n={n} live={live} pick={pick} /> : (
          <div data-loop={n.id} className="relative flex shrink-0 items-center rounded-[11px] border border-dashed border-accent-dim px-2 pb-3.5 pt-2">
            {render(n.children)}
            <span className={`absolute -bottom-2 left-2.5 whitespace-nowrap px-1.5 text-[11px] text-mute ${tone === 'soft' ? 'bg-panel2' : 'bg-bg'}`}>
              不通过回到{names.get(n.backTo) ?? n.backTo} · 最多 {n.max} 轮{live?.stages.length ? '' : ''}
            </span>
          </div>
        )}
      </div>
    ));
  if (!outline.length) return null;
  return (
    <div className={`overflow-x-auto ${className}`}>
      <div className="flex w-max items-center pb-2">{render(outline)}</div>
    </div>
  );
}
