// 待办：先记下来、以后再跑的需求。跑起来之后进展跟着运行走。
import { useEffect, useState } from 'react';
import type { RunView, TemplateView, TodoView } from '../../../src/view.ts';
import { api, STATUS_TEXT } from '../api.ts';

const clean = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const GROUPS: { title: string; match: (t: TodoView) => boolean }[] = [
  { title: '等你拍板', match: (t) => t.status === 'waiting' || t.status === 'chat' },
  { title: '还没跑', match: (t) => t.status === 'new' },
  { title: '进行中', match: (t) => t.status === 'running' || t.status === 'paused' || t.status === 'error' },
  { title: '已完成', match: (t) => t.status === 'done' || t.status === 'gone' },
];

export function TodosPage({ runs, onOpenRun }: { runs: Record<string, RunView>; onOpenRun: (id: string) => void }) {
  const [todos, setTodos] = useState<TodoView[]>([]);
  const [templates, setTemplates] = useState<TemplateView[]>([]);
  const [repo, setRepo] = useState('');
  const [text, setText] = useState('');
  // 每条待办跑的时候用哪个流程
  const [pick, setPick] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const reload = () => api.listTodos().then(setTodos, (e) => setError(clean(e)));
  useEffect(() => { api.listTemplates().then((ts) => setTemplates(ts.filter((t) => !t.error))); }, []);
  // 运行的状态一变，待办的进展也跟着变
  const pulse = Object.values(runs).map((r) => `${r.id}:${r.status}:${r.stage}`).join('|');
  useEffect(() => { reload(); }, [pulse]);
  // 新加的待办默认放进上一条用的仓库
  useEffect(() => { if (!repo && todos[0]) setRepo(todos[0].repo); }, [todos]);

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError('');
    try { await fn(); await reload(); } catch (e) { setError(clean(e)); }
    setBusy('');
  };
  const add = () => act('add', async () => { await api.addTodo({ text, repo }); setText(''); });
  const run = (t: TodoView) => act(t.id, async () => { onOpenRun(await api.runTodo(t.id, pick[t.id] ?? t.templateId ?? 'quick')); });

  const field = 'rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent-dim';
  const btn = 'shrink-0 rounded-md px-3 py-1.5 text-sm transition disabled:opacity-40';
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-6 p-8">
        <div>
          <h1 className="text-xl font-semibold">待办</h1>
          <p className="mt-1 text-sm text-mute">想到什么先记下来，有空再让流程去跑。复核时选「留作待办」的问题也会出现在这里。</p>
        </div>

        <div className="space-y-2 rounded-lg border border-line bg-panel p-4">
          <textarea aria-label="待办内容" className={`${field} h-20 w-full resize-none`} placeholder="要做什么？一条待办就是一次运行的需求。" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex gap-2">
            <input aria-label="仓库" className={`${field} min-w-0 flex-1 font-mono`} placeholder="在哪个仓库里做" value={repo} onChange={(e) => setRepo(e.target.value)} />
            <button className={`${btn} border border-line hover:border-accent-dim`} onClick={async () => { const p = await api.pickRepo(); if (p) setRepo(p); }}>选择…</button>
            <button className={`${btn} bg-accent font-medium text-bg hover:brightness-110`} disabled={busy === 'add' || !text.trim() || !repo.trim()} onClick={add}>记下</button>
          </div>
        </div>
        {error && <p className="text-sm text-bad">{error}</p>}

        {GROUPS.map((g) => {
          const list = todos.filter(g.match);
          if (!list.length) return null;
          return (
            <div key={g.title}>
              <div className="mb-2 text-xs text-mute">{g.title}（{list.length}）</div>
              <div className="space-y-2">
                {list.map((t) => (
                  <div key={t.id} data-todo={t.id} className="flex items-start gap-3 rounded-lg border border-line bg-panel px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="whitespace-pre-wrap text-sm">{t.text}</div>
                      <div className="mt-1 truncate text-xs text-mute">
                        {t.repoName}
                        {t.source && '　·　复核时留下的'}
                        {t.status !== 'new' && `　·　${t.status === 'gone' ? '对应的运行已经不在了' : STATUS_TEXT[t.status]}${t.stageName ? `（${t.stageName}）` : ''}`}
                      </div>
                    </div>
                    {t.status === 'new' ? (
                      <>
                        <select aria-label="用哪个流程" className="shrink-0 rounded-md border border-line bg-bg px-2 py-1.5 text-sm outline-none" value={pick[t.id] ?? t.templateId ?? 'quick'} onChange={(e) => setPick({ ...pick, [t.id]: e.target.value })}>
                          {templates.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </select>
                        <button className={`${btn} bg-accent font-medium text-bg hover:brightness-110`} disabled={busy === t.id} onClick={() => run(t)}>跑这条</button>
                      </>
                    ) : t.runId && t.status !== 'gone' ? (
                      <button className={`${btn} border border-line hover:border-accent-dim`} onClick={() => onOpenRun(t.runId!)}>{t.status === 'waiting' || t.status === 'chat' ? '去拍板' : '查看'}</button>
                    ) : null}
                    <button className={`${btn} text-mute hover:text-bad`} title="删掉这条待办（不影响已经开始的运行）" disabled={busy === t.id} onClick={() => act(t.id, () => api.removeTodo(t.id))}>删除</button>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
        {!todos.length && <p className="text-sm text-mute">还没有待办。</p>}
      </div>
    </div>
  );
}
