import { useEffect, useState } from 'react';
import type { Quota } from '../../../src/quota.ts';
import type { RunView } from '../../../src/view.ts';
import { api } from '../api.ts';
import type { Page } from '../App.tsx';

const GROUPS: { title: string; match: (v: RunView) => boolean }[] = [
  { title: '待确认', match: (v) => v.status === 'waiting' || v.status === 'chat' },
  { title: '进行中', match: (v) => v.status === 'running' },
  { title: '已暂停', match: (v) => v.status === 'paused' || v.status === 'error' },
  { title: '已完成', match: (v) => v.status === 'done' },
];

// 一次运行现在到哪了，一句话
function where(v: RunView) {
  if (!v.stages.length) return '无法读取';
  if (v.status === 'done') return v.merged ? (v.workspaceKind === 'folder' ? '已放回' : '已合并') : '已完成';
  return v.stages.find((s) => s.id === v.stage)?.name ?? '';
}

const windowName = (minutes: number) => (minutes === 300 ? '5 小时' : minutes === 10080 ? '本周' : minutes >= 1440 ? `${Math.round(minutes / 1440)} 天` : `${Math.round(minutes / 60)} 小时`);
const clock = (t: number) => {
  const d = new Date(t);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === new Date().toDateString() ? hm : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
};

// 订阅额度：每个订阅在各个时间窗口里用了多少。有模型在运行时一分钟刷新一次，平时五分钟一次
function QuotaPanel({ busy }: { busy: number }) {
  const [list, setList] = useState<Quota[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => api.quotas?.().then((q) => alive && setList(q)).catch(() => {});
    load();
    const timer = setInterval(load, busy ? 60_000 : 300_000);
    return () => { alive = false; clearInterval(timer); };
  }, [busy]);
  const shown = list.filter((q) => q.windows.length);
  if (!shown.length) return null;
  return (
    <div data-quota className="nodrag mb-1 border-t border-line px-2 pb-1 pt-2.5">
      <div className="pb-1 text-xs text-mute">订阅额度</div>
      {shown.map((q) => (
        <div key={q.cli} className="py-1" title={`${q.plan ? `套餐：${q.plan}\n` : ''}${q.cli === 'claude' ? '数据来自最近一次调用' : '实时查询'}，更新于 ${clock(q.at)}`}>
          <div className="flex items-baseline justify-between text-xs">
            <span className="text-ink/80">{q.cli}</span>
            {q.limited && <span className="text-bad">已达上限</span>}
          </div>
          {q.windows.map((w) => (
            <div key={w.minutes} className="mt-1 flex items-center gap-2 text-[11px] text-mute" title={w.resetsAt ? `${clock(w.resetsAt)} 重置` : undefined}>
              <span className="w-9 shrink-0">{windowName(w.minutes)}</span>
              <span className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-line"><span className={`block h-full rounded-full ${w.usedPercent >= 90 ? 'bg-bad' : w.usedPercent >= 70 ? 'bg-warn' : 'bg-ink/60'}`} style={{ width: `${Math.min(100, w.usedPercent)}%` }} /></span>
              <span className="w-8 shrink-0 text-right tabular-nums">{w.usedPercent}%</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// 标志：落槌。底色跟文字走，图形用侧栏的底色镂出来
export function Logo({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <rect width="64" height="64" rx="14" fill="currentColor" />
      <g fill="none" stroke="var(--color-side)" strokeLinecap="round" strokeWidth="5">
        <rect x="15" y="17" width="24" height="13" rx="3" transform="rotate(-45 27 23.5)" fill="var(--color-side)" stroke="none" />
        <path d="M31 28 L45 42" />
        <path d="M16 48 H38" />
      </g>
    </svg>
  );
}

export function Sidebar({ runs, page, onPage }: { runs: RunView[]; page: Page; onPage: (p: Page) => void }) {
  const sorted = [...runs].sort((a, b) => b.id.localeCompare(a.id));
  const row = (on: boolean) => `nodrag flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-left transition-colors ${on ? 'bg-hover text-ink' : 'text-ink/80 hover:bg-hover'}`;
  return (
    <aside className="drag flex w-[248px] shrink-0 flex-col border-r border-line bg-side px-2 pb-2">
      <div className="h-10" />
      <div className="flex items-center justify-between px-2 pb-2">
        <b className="flex items-center gap-2 font-semibold"><Logo />Gavel</b>
        <button title="新建运行" className="nodrag grid h-7 w-7 place-items-center rounded-[7px] text-mute hover:bg-hover hover:text-ink" onClick={() => onPage({ kind: 'new' })}>＋</button>
      </div>
      <button className={row(page.kind === 'new')} onClick={() => onPage({ kind: 'new' })}>＋ 新建运行</button>
      <button className={row(page.kind === 'todos')} onClick={() => onPage({ kind: 'todos' })}>☑ 待办</button>
      <button className={row(page.kind === 'templates')} onClick={() => onPage({ kind: 'templates' })}>▤ 流程模板</button>

      <div className="nodrag mt-1 min-h-0 flex-1 overflow-y-auto">
        {GROUPS.map((g) => {
          const list = sorted.filter(g.match);
          if (!list.length) return null;
          return (
            <div key={g.title}>
              <div className="px-2 pb-1 pt-3.5 text-xs text-mute">{g.title}（{list.length}）</div>
              {list.map((v) => {
                const on = page.kind === 'run' && page.id === v.id;
                const dot = v.status === 'waiting' || v.status === 'chat' ? 'bg-warn' : v.status === 'running' ? 'pulse bg-go' : v.status === 'error' ? 'bg-bad' : 'bg-faint';
                return (
                  <button key={v.id} className={`block w-full rounded-[7px] px-2 py-1.5 text-left ${on ? 'bg-hover' : 'hover:bg-hover'}`} onClick={() => onPage({ kind: 'run', id: v.id })}>
                    <div className="flex items-center gap-2">
                      <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${dot}`} />
                      <span className="truncate">{v.request.split('\n')[0] || v.repoName}</span>
                    </div>
                    <div className="truncate pl-[15px] text-xs text-mute">{v.repoName} · {where(v)}</div>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
      <QuotaPanel busy={runs.filter((v) => v.status === 'running').length} />
      <button className={row(page.kind === 'settings')} onClick={() => onPage({ kind: 'settings' })}>⚙ 设置</button>
    </aside>
  );
}
