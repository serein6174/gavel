// 流程模板：左边列表，右边上面是流程图、下面是模板文本。边改边检查；自带的只读，要改先复制一份。
import { useEffect, useRef, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { EditorView } from '@codemirror/view';
import type { CheckResult, TemplateView } from '../../../src/view.ts';
import { api } from '../api.ts';
import { Flow } from './Flow.tsx';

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

  const reload = () => api.listTemplates().then(setList);
  useEffect(() => { reload(); }, []);
  useEffect(() => {
    setCopyTo(null);
    setMessage('');
    setOutline(null);
    api.readTemplate(id).then((t) => { setSaved(t); setText(t); }, (e) => setMessage(clean(e)));
  }, [id]);
  // 停手 300 毫秒后检查一次
  useEffect(() => {
    if (!text) return;
    let live = true;
    const timer = setTimeout(() => {
      api.checkTemplate(id, text).then((r) => { if (!live) return; setCheck(r); if (r.ok) setOutline(r); }, (e) => live && setMessage(clean(e)));
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [id, text]);

  const current = list.find((t) => t.id === id);
  const builtin = current?.builtin ?? true;
  const dirty = text !== saved;
  const issues = check && !check.ok ? check.issues : [];

  const save = async () => {
    try { await api.saveTemplate(id, text); setSaved(text); setMessage('已保存'); await reload(); } catch (e) { setMessage(clean(e)); }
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

  const btn = 'rounded-md px-3 py-1.5 text-sm transition disabled:opacity-40';
  return (
    <div className="flex h-full">
      <div className="w-56 shrink-0 overflow-y-auto border-r border-line p-2">
        <div className="px-2 py-1.5 text-xs text-mute">流程模板</div>
        {list.map((t) => (
          <button key={t.id} onClick={() => { if (!dirty || confirm('有没保存的修改，放弃吗？')) setId(t.id); }}
            className={`w-full rounded-md px-3 py-2 text-left text-sm ${t.id === id ? 'bg-panel2' : 'hover:bg-panel2'}`}>
            <div className="flex items-center gap-2">
              <span className="truncate font-medium">{t.name}</span>
              {t.error && <span className="shrink-0 text-xs text-bad">有问题</span>}
            </div>
            <div className="truncate font-mono text-xs text-mute">{t.id}{t.builtin ? '　自带' : '　自己的'}</div>
          </button>
        ))}
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-3 border-b border-line px-5 py-3">
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-semibold">{(check?.ok ? check.name : current?.name) ?? id}{dirty && <span className="ml-2 text-xs font-normal text-warn">有没保存的修改</span>}</h1>
            <p className="truncate text-xs text-mute">{builtin ? '自带的模板不能直接改。复制一份，就可以按自己的需要调整。' : (check?.ok ? check.description : current?.description) ?? ''}</p>
          </div>
          {message && <span className="shrink-0 text-xs text-mute">{message}</span>}
          {copyTo === null ? (
            <button className={`${btn} border border-line hover:border-accent-dim`} onClick={() => setCopyTo(`${id}-2`)}>复制一份</button>
          ) : (
            <span className="flex shrink-0 items-center gap-2">
              <input autoFocus aria-label="新模板的编号" className="w-36 rounded-md border border-line bg-bg px-2 py-1 font-mono text-sm outline-none focus:border-accent-dim" value={copyTo}
                onChange={(e) => setCopyTo(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') copy(); }} />
              <button className={`${btn} bg-accent font-medium text-bg`} onClick={copy}>复制</button>
              <button className={`${btn} text-mute`} onClick={() => setCopyTo(null)}>取消</button>
            </span>
          )}
          {!builtin && <button className={`${btn} border border-bad/50 text-bad hover:bg-bad/10`} onClick={remove}>删除</button>}
          {!builtin && <button className={`${btn} bg-accent font-medium text-bg hover:brightness-110`} disabled={!dirty || issues.length > 0} onClick={save}>保存</button>}
        </div>

        <div className="shrink-0 border-b border-line">
          {outline ? <Flow outline={outline.outline} className="px-5 pt-4" /> : <div className="p-4 text-sm text-mute">{issues.length ? '模板有问题，改对之后这里会画出流程。' : '加载中…'}</div>}
        </div>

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
