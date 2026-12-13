// 流程图：顶上细细的一条，只说结构和走到哪了。每一步一个小框，循环用虚线圈起来。
// 结构由模板算出来，不能拖。新建运行时可以直接在图上给每个角色选模型，这时每一步画得大一些。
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

// 编辑模板时：点选步骤（按住 Shift 多选），在两步之间插入
export interface FlowEdit {
  selected: string[];
  onSelect: (id: string, add: boolean) => void;
  // parent：插在哪个循环里（null 是最外层）；index：插在第几个位置
  onInsert: (parent: string | null, index: number) => void;
}

// 新建运行时：在图上选模型
export interface FlowPick {
  roles: Record<string, string>;
  models: { name: string; label?: string }[];
  onPick: (role: string, model: string) => void;
}

const GATE: Record<string, string> = { always: '', 'on-issue': '有问题时确认', auto: '自动' };
// 拆分并行里每条任务的状态
const TASK: Record<string, { text: string; dot: string }> = {
  waiting: { text: '等待', dot: 'bg-faint' }, working: { text: '进行中', dot: 'pulse bg-go' }, integrated: { text: '已集成', dot: 'bg-accent' },
  failed: { text: '未通过', dot: 'bg-bad' }, conflict: { text: '集成冲突', dot: 'bg-bad' }, blocked: { text: '被阻塞', dot: 'bg-warn' },
};

function StageBox({ n, live, pick, edit }: { n: Stage; live?: FlowLive; pick?: FlowPick; edit?: FlowEdit }) {
  const view = live?.stages.find((s) => s.id === n.id);
  const status = view?.status;
  const isCurrent = live?.current === n.id;
  const waiting = isCurrent && (live?.status === 'waiting' || live?.status === 'chat');
  const running = isCurrent && live?.status === 'running';
  const done = status === 'final';
  const todo = !!live && !done && !isCurrent && status !== 'stale';
  const clickable = !!live?.onView && n.kind !== 'deliver' && (status === 'final' || status === 'stale' || status === 'awaiting' || isCurrent);

  // 谁来做：运行时写模型名，只看模板时写角色名
  const names = n.roleIds.map((r, i) => {
    const name = view?.roleModels?.[r] ?? live?.roles[r] ?? n.roles[i];
    return /^(claude|codex|gemini)$/.test(name) ? `${name} 默认` : name;
  });
  const who = n.kind === 'run' ? '' : n.kind === 'deliver' ? '你'
    : n.kind === 'chat' ? `你 + ${names[0] ?? ''}`
    : names.join(n.kind === 'parallel' ? ' ∥ ' : '、');
  const gate = status === 'stale' ? '需重新运行' : waiting ? (live?.status === 'chat' ? '待回复' : '待确认') : GATE[n.gate];
  const sub = [who, n.kind === 'execute' && !live ? '可修改文件' : '', gate].filter(Boolean).join(' · ');

  // 选模型的时候：框大一些，每个角色一行，下拉框和框一样宽
  if (pick) {
    return (
      <div data-stage={n.id} className={`shrink-0 rounded-[10px] border border-accent-dim bg-bg px-3 pb-2.5 pt-2 ${n.roleIds.length ? 'w-[146px]' : 'min-w-[92px]'}`}>
        <div className="text-[14px] font-medium">{n.name}</div>
        {n.kind === 'run' && n.note && <div className="truncate font-mono text-[11px] text-mute" title={n.note}>{n.note}</div>}
        {n.kind === 'execute' && n.note && <div className="text-[11px] text-mute">{n.note}</div>}
        {n.kind === 'deliver' && <div className="text-xs text-mute">由你确认</div>}
        {n.roleIds.map((r, i) => (
          <label key={r} className="mt-1.5 block">
            {n.roleIds.length > 1 && <span className="mb-0.5 block text-[11px] text-mute">{n.roles[i]}</span>}
            <span className="relative block">
              <select data-role-select={r} aria-label={n.roles[i]} className="w-full cursor-pointer appearance-none truncate rounded-md border border-line bg-bg py-1 pl-2 pr-6 text-[13px] outline-none hover:border-accent-dim focus:border-ink"
                value={pick.roles[r] ?? ''} onChange={(e) => pick.onPick(r, e.target.value)}>
                {pick.roles[r] && !pick.models.some((m) => m.name === pick.roles[r]) && <option value={pick.roles[r]}>{pick.roles[r]}（当前不可用）</option>}
                {pick.models.map((m) => <option key={m.name} value={m.name}>{m.label ?? m.name}</option>)}
              </select>
              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-mute">▾</span>
            </span>
          </label>
        ))}
        {n.escalate && (
          <label className="mt-1.5 block" title="同一项连续两轮没修好时，换这个模型来修">
            <span className="mb-0.5 block text-[11px] text-mute">{n.escalate.label}</span>
            <span className="relative block">
              <select data-role-select={n.escalate.id} aria-label={n.escalate.label} className="w-full cursor-pointer appearance-none truncate rounded-md border border-line bg-bg py-1 pl-2 pr-6 text-[13px] outline-none hover:border-accent-dim focus:border-ink"
                value={pick.roles[n.escalate.id] ?? ''} onChange={(e) => pick.onPick(n.escalate!.id, e.target.value)}>
                <option value="">不换人</option>
                {pick.roles[n.escalate.id] && !pick.models.some((m) => m.name === pick.roles[n.escalate!.id]) && <option value={pick.roles[n.escalate.id]}>{pick.roles[n.escalate.id]}（当前不可用）</option>}
                {pick.models.map((m) => <option key={m.name} value={m.name}>{m.label ?? m.name}</option>)}
              </select>
              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-mute">▾</span>
            </span>
          </label>
        )}
        {(GATE[n.gate] || n.kind === 'chat') && <div className="mt-1.5 text-[11.5px] text-mute">{[n.kind === 'chat' ? '与你对话' : '', GATE[n.gate]].filter(Boolean).join(' · ')}</div>}
      </div>
    );
  }

  const picked = edit?.selected.includes(n.id);
  return (
    <div data-stage={n.id} title={edit ? '点击选中，按住 Shift 多选' : clickable ? '查看该步骤的产出' : undefined}
      onClick={(e) => { if (edit) { e.stopPropagation(); edit.onSelect(n.id, e.shiftKey); } else if (clickable) live!.onView!(n.id); }}
      className={`min-w-[88px] shrink-0 rounded-lg border bg-bg px-2.5 py-1.5 transition
        ${picked ? 'border-ink shadow-[0_0_0_2px_var(--color-ink)]' : isCurrent ? 'border-ink shadow-[0_0_0_1px_var(--color-ink)]' : status === 'stale' ? 'border-dashed border-warn' : todo ? 'border-line' : 'border-accent-dim'}
        ${clickable || edit ? 'cursor-pointer hover:bg-panel2' : ''} ${live?.viewing === n.id ? 'bg-panel2' : ''}`}>
      <div className={`flex items-center gap-1.5 whitespace-nowrap text-[13px] ${todo ? 'text-mute' : 'font-medium'}`}>
        {live && <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${waiting ? 'bg-warn' : running ? 'pulse bg-go' : 'bg-faint'}`} />}
        {n.name}
        {done && <span className="text-[11px] font-normal text-mute">✓</span>}
      </div>
      {n.kind === 'run' && n.note && <div className={`max-w-[150px] truncate font-mono text-[11px] ${todo ? 'text-faint' : 'text-mute'}`} title={n.note}>{n.note}</div>}
      {sub && <div className={`whitespace-nowrap text-[11.5px] ${todo ? 'text-faint' : waiting ? 'text-warn' : 'text-mute'} ${live ? 'pl-[13px]' : ''}`}>{sub}</div>}
      {view?.tasks && (
        <div className="mt-1 space-y-0.5 border-t border-line pt-1 pl-[13px]">
          {view.tasks.map((t) => (
            <div key={t.id} data-task={t.id} className="flex max-w-[180px] items-center gap-1.5 text-[11.5px] text-mute" title={`${t.id} ${t.title}：${TASK[t.status]?.text ?? t.status}${t.rounds ? `，第 ${t.rounds} 轮` : ''}`}>
              <span className={`h-[6px] w-[6px] shrink-0 rounded-full ${TASK[t.status]?.dot ?? 'bg-faint'}`} />
              <span className="shrink-0 font-mono">{t.id}</span>
              <span className="truncate">{t.title}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const Line = () => (
  <span className="relative h-px w-4 shrink-0 bg-accent-dim" aria-hidden>
    <span className="absolute -top-[3px] right-0 h-1.5 w-1.5 rotate-45 border-r border-t border-accent-dim" />
  </span>
);

// tone：图画在什么底色上，循环的说明文字要用同样的底色盖住虚线
export function Flow({ outline, live, pick, edit, tone = 'bg', className = '' }: { outline: OutlineNode[]; live?: FlowLive; pick?: FlowPick; edit?: FlowEdit; tone?: 'bg' | 'soft'; className?: string }) {
  const names = new Map<string, string>();
  const collect = (ns: OutlineNode[]) => ns.forEach((c) => (c.type === 'stage' ? names.set(c.id, c.name) : collect(c.children)));
  collect(outline);
  // 编辑时两步之间的「＋」
  const Plus = ({ parent, index }: { parent: string | null; index: number }) => (
    <button data-insert={`${parent ?? ''}:${index}`} title="在这里插入一步" onClick={(e) => { e.stopPropagation(); edit!.onInsert(parent, index); }}
      className="mx-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border border-dashed border-accent-dim text-[12px] leading-none text-mute hover:border-ink hover:text-ink">＋</button>
  );
  const render = (nodes: OutlineNode[], parent: string | null = null): React.ReactNode => (
    <>
      {edit && <Plus parent={parent} index={0} />}
      {nodes.map((n, i) => (
        <div key={n.id} className="flex items-center">
          {i > 0 && <Line />}
          {i > 0 && edit && <><Plus parent={parent} index={i} /><Line /></>}
          {n.type === 'stage' ? <StageBox n={n} live={live} pick={pick} edit={edit} /> : (
            <div data-loop={n.id} onClick={(e) => { if (edit) { e.stopPropagation(); edit.onSelect(n.id, e.shiftKey); } }}
              className={`relative flex shrink-0 items-center rounded-[11px] border border-dashed px-2 pb-3.5 pt-2 ${edit?.selected.includes(n.id) ? 'border-ink' : 'border-accent-dim'} ${edit ? 'cursor-pointer' : ''}`}>
              {render(n.children, n.id)}
              <span className={`absolute -bottom-2 left-2.5 whitespace-nowrap px-1.5 text-[11px] text-mute ${tone === 'soft' ? 'bg-panel2' : 'bg-bg'}`}>
                未通过则退回{names.get(n.backTo) ?? n.backTo} · 最多 {n.max} 轮
              </span>
            </div>
          )}
        </div>
      ))}
      {edit && nodes.length > 0 && <><Line /><Plus parent={parent} index={nodes.length} /></>}
    </>
  );
  if (!outline.length) return null;
  return (
    <div className={`overflow-x-auto ${className}`}>
      <div className="mx-auto flex w-max items-center pb-2">{render(outline)}</div>
    </div>
  );
}
