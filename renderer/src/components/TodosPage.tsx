// 待办：先记下来、以后再跑的需求。跑起来之后进展跟着运行走。
import { useEffect, useState } from 'react';
import type { RunView, TemplateView, TodoView } from '../../../src/view.ts';
import { api, STATUS_TEXT } from '../api.ts';

const clean = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const GROUPS: { title: string; match: (t: TodoView) => boolean }[] = [
  { title: '待确认', match: (t) => t.status === 'waiting' || t.status === 'chat' },
  { title: '未开始', match: (t) => t.status === 'new' },
  { title: '进行中', match: (t) => t.status === 'running' || t.status === 'paused' || t.status === 'error' },
  { title: '已完成', match: (t) => t.status === 'done' || t.status === 'gone' },
];

// 跑一条待办时的选择：用哪个流程、各角色用哪个模型、流程的参数、花费上限
interface Choice { templateId?: string; roles?: Record<string, string>; params?: Record<string, string>; budget?: string }

export function TodosPage({ runs, onOpenRun }: { runs: Record<string, RunView>; onOpenRun: (id: string) => void }) {
  const [todos, setTodos] = useState<TodoView[]>([]);
  const [templates, setTemplates] = useState<TemplateView[]>([]);
  const [models, setModels] = useState<{ name: string; label?: string; tools: boolean; available?: boolean }[]>([]);
  const [repo, setRepo] = useState('');
  const [text, setText] = useState('');
  const [choice, setChoice] = useState<Record<string, Choice>>({});
  // 展开了选项的那一条
  const [open, setOpen] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');

  const reload = () => api.listTodos().then(setTodos, (e) => setError(clean(e)));
  useEffect(() => {
    api.listTemplates().then((ts) => setTemplates(ts.filter((t) => !t.error)));
    api.listModels().then(setModels, () => {});
  }, []);
  // 运行的状态一变，待办的进展也跟着变
  const pulse = Object.values(runs).map((r) => `${r.id}:${r.status}:${r.stage}`).join('|');
  useEffect(() => { reload(); }, [pulse]);
  // 新加的待办默认放进上一条用的仓库
  useEffect(() => { if (!repo && todos[0]) setRepo(todos[0].repo); }, [todos]);

  const templateOf = (t: TodoView) => templates.find((x) => x.id === (choice[t.id]?.templateId ?? t.templateId ?? 'quick')) ?? templates[0];
  const set = (id: string, patch: Choice) => setChoice((c) => ({ ...c, [id]: { ...c[id], ...patch } }));
  const budgetBad = (t: TodoView) => { const b = choice[t.id]?.budget; return b !== undefined && b.trim() !== '' && !(Number(b) > 0); };

  const start = (t: TodoView) => {
    const c = choice[t.id] ?? {};
    const tpl = templateOf(t);
    // 留空就是不限（传 0）；没动过就用模板里写的
    const budgetUsd = c.budget === undefined ? undefined : c.budget.trim() ? Number(c.budget) : 0;
    return api.runTodo(t.id, tpl.id, { roles: c.roles, params: c.params, budgetUsd });
  };

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError('');
    setNote('');
    try { await fn(); } catch (e) { setError(clean(e)); }
    await reload();
    setBusy('');
  };
  const add = () => act('add', async () => { await api.addTodo({ text, repo }); setText(''); });
  const runOne = (t: TodoView) => act(t.id, async () => { onOpenRun(await start(t)); });
  // 一次跑几条：都放到后台，各自停在第一张要你拍板的卡上，你回头集中处理
  const runSelected = () => act('batch', async () => {
    const picked = todos.filter((t) => t.status === 'new' && selected.includes(t.id));
    let ok = 0;
    const failed: string[] = [];
    for (const t of picked) {
      try { await start(t); ok++; } catch (e) { failed.push(clean(e)); }
    }
    setSelected([]);
    setNote(`已开始 ${ok} 条${failed.length ? `，${failed.length} 条启动失败` : ''}。需要确认时会出现在「待确认」中。`);
    if (failed.length) setError([...new Set(failed)].join('；'));
  });

  const fresh = todos.filter((t) => t.status === 'new');
  const field = 'rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent-dim';
  const small = 'rounded-md border border-line bg-bg px-2 py-1.5 text-sm outline-none focus:border-accent-dim';
  const btn = 'shrink-0 rounded-md px-3 py-1.5 text-sm transition disabled:opacity-40';
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-6 p-8">
        <div>
          <h1 className="text-xl font-semibold">待办</h1>
          <p className="mt-1 text-sm text-mute">随时记录想做的事，之后交给流程运行。复核时转为待办的问题也会出现在这里。</p>
        </div>

        <div className="space-y-2 rounded-lg border border-line bg-panel p-4">
          <textarea aria-label="待办内容" className={`${field} h-20 w-full resize-none`} placeholder="描述要完成的任务。每条待办对应一次运行。" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex gap-2">
            <input aria-label="仓库" className={`${field} min-w-0 flex-1 font-mono`} placeholder="目标仓库路径" value={repo} onChange={(e) => setRepo(e.target.value)} />
            <button className={`${btn} border border-line hover:border-accent-dim`} onClick={async () => { const p = await api.pickRepo(); if (p) setRepo(p); }}>选择…</button>
            <button className={`${btn} bg-accent font-medium text-bg hover:brightness-110`} disabled={busy === 'add' || !text.trim() || !repo.trim()} onClick={add}>添加</button>
          </div>
        </div>
        {note && <p className="text-sm text-accent">{note}</p>}
        {error && <p className="text-sm text-bad">{error}</p>}

        {GROUPS.map((g) => {
          const list = todos.filter(g.match);
          if (!list.length) return null;
          const isNew = g.title === '未开始';
          return (
            <div key={g.title}>
              <div className="mb-2 flex items-center gap-3 text-xs text-mute">
                <span>{g.title}（{list.length}）</span>
                {isNew && fresh.length > 1 && (
                  <>
                    <button className="hover:text-ink" onClick={() => setSelected(selected.length === fresh.length ? [] : fresh.map((t) => t.id))}>
                      {selected.length === fresh.length ? '取消全选' : '全选'}
                    </button>
                    {selected.length > 0 && (
                      <button className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-bg disabled:opacity-40" disabled={busy === 'batch'} onClick={runSelected}>
                        后台运行选中的 {selected.length} 条
                      </button>
                    )}
                  </>
                )}
              </div>
              <div className="space-y-2">
                {list.map((t) => {
                  const tpl = templateOf(t);
                  const c = choice[t.id] ?? {};
                  return (
                    <div key={t.id} data-todo={t.id} className="rounded-lg border border-line bg-panel px-4 py-3">
                      <div className="flex items-start gap-3">
                        {isNew && fresh.length > 1 && (
                          <input type="checkbox" aria-label="选中这条" className="mt-1 accent-[var(--color-accent)]" checked={selected.includes(t.id)}
                            onChange={(e) => setSelected(e.target.checked ? [...selected, t.id] : selected.filter((x) => x !== t.id))} />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="whitespace-pre-wrap text-sm">{t.text}</div>
                          <div className="mt-1 truncate text-xs text-mute">
                            {t.repoName}
                            {t.source && '　·　来自复核'}
                            {t.status !== 'new' && `　·　${t.status === 'gone' ? '对应的运行已删除' : STATUS_TEXT[t.status]}${t.stageName ? `（${t.stageName}）` : ''}`}
                          </div>
                        </div>
                        {t.status === 'new' && tpl ? (
                          <>
                            <select aria-label="选择流程" className={`shrink-0 ${small}`} value={tpl.id} onChange={(e) => set(t.id, { templateId: e.target.value, roles: undefined, params: undefined, budget: undefined })}>
                              {templates.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                            </select>
                            <button className={`${btn} border border-line hover:border-accent-dim ${open === t.id ? 'text-accent' : ''}`} onClick={() => setOpen(open === t.id ? null : t.id)}>选项</button>
                            <button className={`${btn} bg-accent font-medium text-bg hover:brightness-110`} disabled={busy === t.id || budgetBad(t)} onClick={() => runOne(t)}>开始运行</button>
                          </>
                        ) : t.runId && t.status !== 'gone' ? (
                          <button className={`${btn} border border-line hover:border-accent-dim`} onClick={() => onOpenRun(t.runId!)}>{t.status === 'waiting' || t.status === 'chat' ? '去确认' : '查看'}</button>
                        ) : null}
                        <button className={`${btn} text-mute hover:text-bad`} title="删除这条待办（不影响已开始的运行）" disabled={busy === t.id} onClick={() => act(t.id, () => api.removeTodo(t.id))}>删除</button>
                      </div>

                      {open === t.id && t.status === 'new' && tpl && (
                        <div className="mt-3 grid grid-cols-3 gap-2 border-t border-line pt-3">
                          {tpl.roles.map((r) => (
                            <label key={r.name} className="flex items-center justify-between rounded-md border border-line px-3 py-1.5 text-sm">
                              <span>{r.label}</span>
                              <select className="bg-transparent text-accent outline-none" value={c.roles?.[r.name] ?? r.default} onChange={(e) => set(t.id, { roles: { ...c.roles, [r.name]: e.target.value } })}>
                                {r.optional && <option value="">不启用</option>}
                                {models.filter((m) => m.available !== false).map((m) => <option key={m.name} value={m.name}>{m.label ?? m.name}</option>)}
                              </select>
                            </label>
                          ))}
                          {tpl.params.map((p) => (
                            <label key={p.name} className="col-span-2 block text-xs text-mute">
                              {p.label}
                              <input aria-label={p.label} className={`mt-1 w-full font-mono text-ink ${small}`} value={c.params?.[p.name] ?? p.default ?? ''} onChange={(e) => set(t.id, { params: { ...c.params, [p.name]: e.target.value } })} />
                            </label>
                          ))}
                          <label className="block text-xs text-mute">
                            花费上限（美元，留空不限）
                            <input aria-label="花费上限" inputMode="decimal" placeholder="不限" className={`mt-1 w-full text-ink ${small}`} value={c.budget ?? (tpl.budgetUsd ? String(tpl.budgetUsd) : '')} onChange={(e) => set(t.id, { budget: e.target.value })} />
                            {budgetBad(t) && <span className="text-bad">只写数字，比如 5</span>}
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
        {!todos.length && <p className="text-sm text-mute">暂无待办。</p>}
      </div>
    </div>
  );
}
