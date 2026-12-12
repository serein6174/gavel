import type { RunView } from '../../../src/view.ts';
import type { Page } from '../App.tsx';
import { stageLabel } from '../api.ts';

const GROUPS: { title: string; match: (v: RunView) => boolean; dot: string }[] = [
  { title: '等你拍板', match: (v) => v.status === 'waiting' || v.status === 'chat', dot: 'bg-accent' },
  { title: '运行中', match: (v) => v.status === 'running', dot: 'bg-accent pulse' },
  { title: '已暂停', match: (v) => v.status === 'paused' || v.status === 'error', dot: 'bg-mute' },
  { title: '已完成', match: (v) => v.status === 'done', dot: 'bg-accent-dim' },
];

function stageTag(v: RunView) {
  if (v.stage === 'done') return v.stages.length ? '完成' : '';
  return stageLabel(v, v.stage);
}

export function Sidebar({ runs, page, onPage }: { runs: RunView[]; page: Page; onPage: (p: Page) => void }) {
  const sorted = [...runs].sort((a, b) => b.id.localeCompare(a.id));
  const item = 'nodrag w-full rounded-md px-3 py-2 text-left text-sm transition-colors';
  return (
    <aside className="drag flex w-64 shrink-0 flex-col border-r border-line bg-panel">
      <div className="h-11" />
      <div className="px-4 pb-3 text-lg font-semibold tracking-wide text-accent">Gavel</div>
      <div className="px-2">
        <button className={`${item} ${page.kind === 'new' ? 'bg-panel2 text-accent' : 'text-ink hover:bg-panel2'}`} onClick={() => onPage({ kind: 'new' })}>
          ＋ 新建运行
        </button>
        <button className={`${item} ${page.kind === 'todos' ? 'bg-panel2 text-accent' : 'text-ink hover:bg-panel2'}`} onClick={() => onPage({ kind: 'todos' })}>
          ☑ 待办
        </button>
      </div>
      <div className="nodrag mt-3 min-h-0 flex-1 overflow-y-auto px-2">
        {GROUPS.map((g) => {
          const list = sorted.filter(g.match);
          if (!list.length) return null;
          return (
            <div key={g.title} className="mb-3">
              <div className="px-3 py-1 text-xs text-mute">{g.title}（{list.length}）</div>
              {list.map((v) => {
                const active = page.kind === 'run' && page.id === v.id;
                return (
                  <button key={v.id} className={`${item} ${active ? 'bg-panel2' : 'hover:bg-panel2'}`} onClick={() => onPage({ kind: 'run', id: v.id })}>
                    <div className="flex items-center gap-2">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${v.status === 'error' ? 'bg-bad' : g.dot}`} />
                      <span className="truncate font-medium">{v.repoName}</span>
                      <span className="ml-auto shrink-0 text-xs text-mute">{stageTag(v)}</span>
                    </div>
                    <div className="mt-0.5 truncate pl-4 text-xs text-mute">{v.request.split('\n')[0]}</div>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
      <div className="border-t border-line p-2">
        <button className={`${item} ${page.kind === 'templates' ? 'bg-panel2 text-accent' : 'text-mute hover:bg-panel2'}`} onClick={() => onPage({ kind: 'templates' })}>
          ▤ 流程模板
        </button>
        <button className={`${item} ${page.kind === 'settings' ? 'bg-panel2 text-accent' : 'text-mute hover:bg-panel2'}`} onClick={() => onPage({ kind: 'settings' })}>
          ⚙ 设置
        </button>
      </div>
    </aside>
  );
}
