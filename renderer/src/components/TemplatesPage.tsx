// 流程模板：左边列表，右边上面是流程图、下面是模板文本。边改边检查；自带的只读，要改先复制一份。
// 也可以用一句话描述想要的流程，让模型写出来，再在这里检查、修改、保存。
import { useEffect, useRef, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { EditorView } from '@codemirror/view';
import type { CheckResult, TemplateView } from '../../../src/view.ts';
import { api } from '../api.ts';
import { Flow } from './Flow.tsx';
import { FlowEditor } from './FlowEditor.tsx';

const theme = EditorView.theme({
  '&': { backgroundColor: 'var(--color-bg)', color: 'var(--color-ink)', height: '100%', fontSize: '12.5px' },
  '.cm-content': { fontFamily: 'var(--font-mono)', caretColor: 'var(--color-accent)' },
  '.cm-gutters': { backgroundColor: 'var(--color-bg)', color: 'var(--color-mute)', border: 'none' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--color-ink) 4%, transparent)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--color-ink) 14%, transparent) !important' },
});

const clean = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function TemplatesPage() {
  const [list, setList] = useState<TemplateView[]>([]);
  const [id, setId] = useState('default');
  const [saved, setSaved] = useState('');
  const [text, setText] = useState('');
  const [check, setCheck] = useState<CheckResult | null>(null);
  // 最近一次通过检查的流程图：写到一半出错时图不消失
  const [outline, setOutline] = useState<Extract<CheckResult, { ok: true }> | null>(null);
  const [copyTo, setCopyTo] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const view = useRef<EditorView | null>(null);
  // 图上编辑：选中了哪几步、正要在哪插入
  const [selected, setSelected] = useState<string[]>([]);
  const [inserting, setInserting] = useState<{ parent: string | null; index: number } | null>(null);
  // 生成出来、还没保存的新流程：存的时候要起一个编号
  const [creating, setCreating] = useState<{ id: string } | null>(null);
  const [gen, setGen] = useState<{ request: string; model: string; useBase: boolean; busy: boolean; note: string } | null>(null);
  const [models, setModels] = useState<Awaited<ReturnType<typeof api.listModels>>>([]);
  // 正在导入的流程：先看预览，确认后才写进自己的模板
  const [importing, setImporting] = useState<{ text: string; preview: NonNullable<Awaited<ReturnType<typeof api.pickImport>>>['preview']; id: string; overwrite: boolean; error: string } | null>(null);
  useEffect(() => { api.listModels().then((m) => setModels(m.filter((x) => x.available !== false)), () => {}); }, []);

  const reload = () => api.listTemplates().then(setList);
  useEffect(() => { reload(); }, []);
  const open = (tid: string) => {
    setCreating(null);
    setSelected([]);
    setInserting(null);
    setCopyTo(null);
    setMessage('');
    setOutline(null);
    api.readTemplate(tid).then((t) => { setSaved(t); setText(t); }, (e) => setMessage(clean(e)));
  };
  useEffect(() => { open(id); }, [id]);
  // 停手 300 毫秒后检查一次
  useEffect(() => {
    if (!text) return;
    let live = true;
    const timer = setTimeout(() => {
      api.checkTemplate(creating ? null : id, text).then((r) => { if (!live) return; setCheck(r); if (r.ok) setOutline(r); }, (e) => live && setMessage(clean(e)));
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [id, text, !!creating]);

  const current = list.find((t) => t.id === id);
  const builtin = creating ? false : current?.builtin ?? true;
  const dirty = text !== saved;
  const issues = check && !check.ok ? check.issues : [];

  const save = async () => {
    if (creating) {
      const to = creating.id.trim();
      if (list.some((t) => t.id === to) && !confirm(`已有编号为 ${to} 的模板，覆盖它？`)) return;
      try { await api.saveTemplate(to, text); await reload(); setCreating(null); if (to === id) open(to); else setId(to); setMessage('已保存'); } catch (e) { setMessage(clean(e)); }
      return;
    }
    try { await api.saveTemplate(id, text); setSaved(text); setMessage('已保存'); await reload(); } catch (e) { setMessage(clean(e)); }
  };
  const exportIt = async () => {
    try { const to = await api.exportTemplate(id); if (to) setMessage(`已导出：${to.split(/[\\/]/).pop()}`); } catch (e) { setMessage(clean(e)); }
  };
  const pickImport = async () => {
    try {
      const r = await api.pickImport();
      if (!r) return;
      // 编号撞了就换一个，免得一不小心盖掉
      let to = r.preview.id;
      for (let n = 2; list.some((t) => t.id === to); n++) to = `${r.preview.id}-${n}`;
      setImporting({ ...r, id: to, overwrite: false, error: '' });
    } catch (e) { setMessage(clean(e)); }
  };
  const doImport = async () => {
    if (!importing) return;
    try {
      await api.importTemplate(importing.text, importing.id.trim(), importing.overwrite);
      const to = importing.id.trim();
      setImporting(null);
      await reload();
      if (to === id) open(to); else setId(to);
      setMessage('已导入');
    } catch (e) { setImporting({ ...importing, error: clean(e) }); }
  };
  // 一句话生成：结果放进编辑器，当作一份还没保存的新流程
  const generate = async () => {
    if (!gen?.request.trim() || !gen.model) return;
    setGen({ ...gen, busy: true, note: '' });
    try {
      const r = await api.generateTemplate(gen.request, gen.model, gen.useBase ? id : undefined);
      setCreating({ id: gen.useBase && !builtin ? id : 'my-flow' });
      setSaved('');
      setText(r.text);
      setCheck(r.check);
      if (r.check.ok) setOutline(r.check);
      setGen({ ...gen, busy: false, note: r.check.ok ? `已生成，检查通过${r.tries > 1 ? `（模型自己改了 ${r.tries - 1} 次）` : ''}。确认流程图没问题后起个编号保存。` : `已生成，但还有 ${r.check.issues.length} 个问题没改好，可以手动修改或换个说法重新生成。` });
    } catch (e) {
      setGen({ ...gen, busy: false, note: clean(e) });
    }
  };
  const copy = async () => {
    const to = (copyTo ?? '').trim();
    try { await api.copyTemplate(id, to); await reload(); setId(to); } catch (e) { setMessage(clean(e)); }
  };
  const remove = async () => {
    if (!confirm(`删除模板「${current?.name ?? id}」？进行中的运行不受影响。`)) return;
    try { await api.deleteTemplate(id); await reload(); setId('default'); } catch (e) { setMessage(clean(e)); }
  };
  const jump = (line?: number) => {
    const v = view.current;
    if (!v || !line) return;
    const pos = v.state.doc.line(Math.min(line, v.state.doc.lines)).from;
    v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    v.focus();
  };

  const btn = 'shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition disabled:opacity-40';
  return (
    <div className="flex h-full">
      <div className="w-56 shrink-0 overflow-y-auto border-r border-line p-2">
        <div className="flex items-center px-2 py-1.5 text-xs text-mute">
          <span className="flex-1">流程模板</span>
          <button className="hover:text-ink" title="导入别人发给你的 .gavel-flow 文件" onClick={pickImport}>导入</button>
        </div>
        {list.map((t) => (
          <button key={t.id} onClick={() => { if (!dirty || confirm('有未保存的修改，确定放弃？')) { if (t.id === id) open(t.id); else setId(t.id); } }}
            className={`w-full rounded-md px-3 py-2 text-left text-sm ${t.id === id && !creating ? 'bg-panel2' : 'hover:bg-panel2'}`}>
            <div className="flex items-center gap-2">
              <span className="truncate font-medium">{t.name}</span>
              {t.error && <span className="shrink-0 text-xs text-bad">有错误</span>}
            </div>
            <div className="truncate font-mono text-xs text-mute">{t.id}{t.builtin ? '　内置' : '　自定义'}</div>
          </button>
        ))}
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-3 border-b border-line px-5 py-3">
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-semibold">{(check?.ok ? check.name : creating ? '新流程' : current?.name) ?? id}{dirty && <span className="ml-2 text-xs font-normal text-warn">未保存</span>}</h1>
            <p className="truncate text-xs text-mute">{creating ? '生成的新流程，起一个编号后保存' : builtin ? '内置模板不可直接修改，复制后即可按需调整。' : (check?.ok ? check.description : current?.description) ?? ''}</p>
          </div>
          {message && <span className="min-w-0 max-w-[30%] truncate text-xs text-mute" title={message}>{message}</span>}
          {!creating && <button className={`${btn} border border-line hover:border-accent-dim`} title="存成一个 .gavel-flow 文件，发给别人用" onClick={exportIt}>导出</button>}
          {!gen && <button className={`${btn} border border-line hover:border-accent-dim`} onClick={() => setGen({ request: '', model: models[0]?.name ?? '', useBase: false, busy: false, note: '' })}>一句话生成</button>}
          {creating ? (
            <span className="flex shrink-0 items-center gap-2">
              <input aria-label="新流程的编号" placeholder="编号，如 my-flow" className="w-36 rounded-md border border-line bg-bg px-2 py-1 font-mono text-sm outline-none focus:border-accent-dim" value={creating.id}
                onChange={(e) => setCreating({ id: e.target.value })} />
              <button className={`${btn} bg-accent font-medium text-bg hover:brightness-110`} disabled={issues.length > 0 || !creating.id.trim()} onClick={save}>保存为新流程</button>
              <button className={`${btn} text-mute`} onClick={() => { if (confirm('丢掉生成的流程？')) open(id); }}>丢掉</button>
            </span>
          ) : copyTo === null ? (
            <button className={`${btn} border border-line hover:border-accent-dim`} onClick={() => setCopyTo(`${id}-2`)}>创建副本</button>
          ) : (
            <span className="flex shrink-0 items-center gap-2">
              <input autoFocus aria-label="新模板的编号" className="w-36 rounded-md border border-line bg-bg px-2 py-1 font-mono text-sm outline-none focus:border-accent-dim" value={copyTo}
                onChange={(e) => setCopyTo(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') copy(); }} />
              <button className={`${btn} bg-accent font-medium text-bg`} onClick={copy}>复制</button>
              <button className={`${btn} text-mute`} onClick={() => setCopyTo(null)}>取消</button>
            </span>
          )}
          {!builtin && !creating && <button className={`${btn} border border-bad/50 text-bad hover:bg-bad/10`} onClick={remove}>删除</button>}
          {!builtin && !creating && <button className={`${btn} bg-accent font-medium text-bg hover:brightness-110`} disabled={!dirty || issues.length > 0} onClick={save}>保存</button>}
        </div>

        {importing && (() => {
          const p = importing.preview;
          const ok = p.check.ok ? p.check : null;
          const taken = list.some((t) => t.id === importing.id.trim());
          return (
            <div data-import className="max-h-[60%] shrink-0 space-y-2.5 overflow-y-auto border-b border-line bg-panel px-5 py-3 text-sm">
              <div className="font-semibold">导入流程：{ok?.name ?? p.id}</div>
              {ok ? (
                <>
                  {ok.description && <p className="text-xs text-mute">{ok.description}</p>}
                  <Flow outline={ok.outline} />
                  <div className={`rounded-md border px-3 py-2 text-xs ${ok.commands.length ? 'border-warn/50 bg-warn/10' : 'border-line'}`}>
                    {ok.commands.length ? (
                      <>
                        <div className="mb-1 font-medium text-warn">会在你电脑上执行的命令（运行时第一次执行前还会再问你）：</div>
                        {ok.commands.map((x, i) => <div key={i} className="font-mono">[{x.stage}] {x.command}</div>)}
                      </>
                    ) : <span className="text-mute">这个流程不会执行任何命令。</span>}
                  </div>
                  <div className="text-xs text-mute">角色：{ok.roles.map((r) => `${r.label}（默认 ${r.model || '不启用'}）`).join('、')}。这台电脑上没有的模型，新建运行时会换成能用的。</div>
                  <div className="text-xs text-mute">包含的文件：{p.files.join('、')}</div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <label className="flex items-center gap-1.5 text-mute">存成编号
                      <input aria-label="导入后的编号" className="w-36 rounded-md border border-line bg-bg px-2 py-1 font-mono text-sm text-ink outline-none focus:border-accent-dim" value={importing.id}
                        onChange={(e) => setImporting({ ...importing, id: e.target.value, error: '' })} />
                    </label>
                    {taken && <label className="flex items-center gap-1.5 text-warn"><input type="checkbox" checked={importing.overwrite} onChange={(e) => setImporting({ ...importing, overwrite: e.target.checked })} />已有这个编号，覆盖它</label>}
                    <span className="flex-1" />
                    <button className={`${btn} bg-accent font-medium text-bg hover:brightness-110`} disabled={!importing.id.trim() || (taken && !importing.overwrite)} onClick={doImport}>导入</button>
                    <button className={`${btn} text-mute hover:text-ink`} onClick={() => setImporting(null)}>取消</button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-xs text-bad">这份流程有问题，不能导入：</p>
                  {!p.check.ok && p.check.issues.map((x, i) => <div key={i} className="text-xs text-bad">{x.line ? `第 ${x.line} 行　` : ''}{x.message}</div>)}
                  <button className={`${btn} text-mute hover:text-ink`} onClick={() => setImporting(null)}>关闭</button>
                </>
              )}
              {importing.error && <p className="whitespace-pre-wrap text-xs text-bad">{importing.error}</p>}
            </div>
          );
        })()}

        {gen && (
          <div className="shrink-0 space-y-2 border-b border-line bg-panel px-5 py-3">
            <textarea aria-label="描述想要的流程" rows={3} className="block w-full resize-none rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent-dim"
              placeholder="用一句话说想要什么样的流程，比如：先让两个模型各写一份方案，我选一份，然后主笔写代码，跑 npm test，通过后换一个模型复核，最后合并"
              value={gen.request} onChange={(e) => setGen({ ...gen, request: e.target.value })} />
            <div className="flex flex-wrap items-center gap-3 text-xs text-mute">
              <label className="flex items-center gap-1.5">用哪个模型写
                <select aria-label="生成用的模型" className="rounded-md border border-line bg-bg px-2 py-1 text-[13px] text-ink" value={gen.model} onChange={(e) => setGen({ ...gen, model: e.target.value })}>
                  {models.map((m) => <option key={m.name} value={m.name}>{m.label ?? m.name}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={gen.useBase} onChange={(e) => setGen({ ...gen, useBase: e.target.checked })} />在「{current?.name ?? id}」的基础上改</label>
              <span className="flex-1" />
              <button className={`${btn} bg-accent font-medium text-bg hover:brightness-110`} disabled={gen.busy || !gen.request.trim() || !gen.model} onClick={generate}>{gen.busy ? '生成中…' : '生成'}</button>
              <button className={`${btn} text-mute hover:text-ink`} disabled={gen.busy} onClick={() => setGen(null)}>收起</button>
            </div>
            {!models.length && <p className="text-xs text-bad">这台电脑上还没有能用的模型，先在「设置」里接入。</p>}
            {gen.note && <p className="text-xs text-mute">{gen.note}</p>}
          </div>
        )}

        <div className="shrink-0 border-b border-line">
          {outline ? (
            <Flow outline={outline.outline} className="px-5 pt-4" edit={builtin ? undefined : {
              selected,
              onSelect: (sid, add) => { setInserting(null); setSelected(add ? (selected.includes(sid) ? selected.filter((x) => x !== sid) : [...selected, sid]) : selected.length === 1 && selected[0] === sid ? [] : [sid]); },
              onInsert: (parent, index) => { setSelected([]); setInserting({ parent, index }); },
            }} />
          ) : <div className="p-4 text-sm text-mute">{issues.length ? '模板有错误，修正后将在此显示流程图。' : '加载中…'}</div>}
          {builtin && outline && <p className="px-5 pb-2 text-xs text-mute">内置模板只读。点右上角「创建副本」后，可以直接在图上插入、删除、修改步骤。</p>}
        </div>
        {!builtin && text && <FlowEditor text={text} onChange={setText} selected={selected} setSelected={setSelected} inserting={inserting} setInserting={setInserting} />}

        {issues.length > 0 && (
          <div className="max-h-36 shrink-0 overflow-y-auto border-b border-bad/40 bg-bad/10 px-5 py-2">
            {issues.map((x, i) => (
              <button key={i} className="block w-full truncate py-0.5 text-left text-xs text-bad hover:underline" onClick={() => jump(x.line)} title={x.message}>
                {x.line ? `第 ${x.line} 行　` : ''}{x.message}
              </button>
            ))}
          </div>
        )}

        <div className="min-h-0 flex-1">
          <CodeMirror value={text} onChange={setText} height="100%" className="h-full" theme={theme} editable={!builtin}
            onCreateEditor={(v) => { view.current = v; }} basicSetup={{ foldGutter: false }} />
        </div>
      </div>
    </div>
  );
}
