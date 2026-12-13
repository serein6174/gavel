// 决策卡：产出（并排 / 标签页）+ 拍板栏。编辑类动作在卡片里直接改文件。
import { useEffect, useState } from 'react';
import type { Action, Answer, Artifact, DecisionCard } from '../../../src/desk.ts';
import type { RunView } from '../../../src/view.ts';
import { api } from '../api.ts';
import { ArtifactView } from './ArtifactView.tsx';
import { Editor } from './Editor.tsx';

// 换文件时整个重建视图，避免新视图先拿到上一个文件的内容
const artifactKey = (a: Artifact) => (a.kind === 'review' || a.kind === 'verify' ? a.json : a.path);

type Pending = { action: Action; text: string; issues: string[]; reason?: string };

export function Artifacts({ artifacts, layout, version = 0 }: { artifacts: Artifact[]; layout?: 'compare'; version?: number }) {
  const [tab, setTab] = useState(0);
  useEffect(() => setTab(0), [artifacts]);
  if (!artifacts.length) return null;
  // 正好两份才并排；更多就用标签页切换
  if (layout === 'compare' && artifacts.length === 2) {
    return (
      <div className="grid h-full min-h-0 grid-cols-2 divide-x divide-line">
        {artifacts.slice(0, 2).map((a, i) => (
          <div key={i} className="flex min-h-0 flex-col">
            <div className="border-b border-line px-6 py-2 text-xs font-medium text-mute">{a.label}</div>
            <div className="min-h-0 flex-1"><ArtifactView key={artifactKey(a)} a={a} version={version} /></div>
          </div>
        ))}
      </div>
    );
  }
  const cur = artifacts[Math.min(tab, artifacts.length - 1)];
  return (
    <div className="flex h-full min-h-0 flex-col">
      {artifacts.length > 1 && (
        <div className="flex gap-1 border-b border-line px-4">
          {artifacts.map((a, i) => (
            <button key={i} className={`border-b-2 px-3 py-2 text-xs ${i === tab ? 'border-accent text-ink' : 'border-transparent text-mute hover:text-ink'}`} onClick={() => setTab(i)}>
              {a.label}
            </button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1"><ArtifactView key={artifactKey(cur)} a={cur} version={version} /></div>
    </div>
  );
}

// 「侧栏」的小图标：一个框，右边一栏涂实
export const PaneIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden className="shrink-0">
    <rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" strokeWidth="1.2" />
    <path d="M9.5 2.5h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-3z" fill="currentColor" opacity=".55" />
  </svg>
);

// 有文稿、方案、代码改动要看的卡片，默认占满整个区域来读；只有几行内容的卡片留在线程里
export const wantsRoom = (card: DecisionCard) => card.artifacts.some((a) => a.kind === 'markdown' || a.kind === 'diff' || a.kind === 'review');

// 决策卡有三种样子：
// - 默认：线程里的一块，内容也在里面（只有几行内容的卡片）
// - compact：线程里只留标题和按钮，要看的东西放在旁边的侧栏里
// - full：占满整个区域，内容和按钮都在（要对比、要编辑时）
// onOpen：打开侧栏；onWide：编辑需要地方，要求占满；autoEdit：一出来就进入某个编辑动作
export function CardPanel({ run, card, full = false, compact = false, onFull, onOpen, onWide, autoEdit }: {
  run: RunView; card: DecisionCard; full?: boolean; compact?: boolean;
  onFull?: (full: boolean) => void; onOpen?: () => void; onWide?: (editKey: string) => void; autoEdit?: string;
}) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [editing, setEditing] = useState<{ action: Action; content: string } | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => { setPending(null); setEditing(null); setBusy(false); }, [card]);
  useEffect(() => {
    const action = autoEdit ? card.actions.find((a) => a.key === autoEdit) : undefined;
    if (action?.editPath) api.readFile(action.editPath).then((content) => setEditing({ action, content }));
  }, [autoEdit]);

  const submit = async (a: Answer) => {
    setBusy(true);
    try { await api.answer(run.id, a); } catch { setBusy(false); }
  };

  const click = async (action: Action) => {
    if (action.danger && !confirm(`确定「${action.label}」？`)) return;
    // 带原因标签的动作先展开，让你顺手点一个原因（可以不点）
    if (!action.input && !action.reasons?.length) return submit({ key: action.key });
    // 线程里地方不够编辑：交给外面换成占满的样子再开始
    if (action.input === 'edit' && compact && onWide) return onWide(action.key);
    if (action.input === 'edit') return setEditing({ action, content: await api.readFile(action.editPath!) });
    setPending({ action, text: '', issues: card.issues ?? [] });
  };

  const saveEdit = async () => {
    if (!editing) return;
    await api.writeFile(editing.action.editPath!, editing.content);
    setVersion((v) => v + 1);
    await submit({ key: editing.action.key });
  };

  const confirmPending = () => {
    if (!pending) return;
    const { action } = pending;
    if (action.input === 'issues') return submit({ key: action.key, issues: pending.issues, text: pending.text, reason: pending.reason });
    if (!action.input) return submit({ key: action.key, reason: pending.reason });
    return submit({ key: action.key, text: pending.text, reason: pending.reason });
  };

  const btn = 'rounded-lg px-3 py-1 text-[13px] transition disabled:opacity-40';
  // 对话积木的卡片，摘要就是产出全文，下面已经展示
  const showSummary = card.summary && run.stages.find((s) => s.id === card.stage)?.kind !== 'chat';

  // 线程里的一块时：并排对比和编辑要固定高度（两边各自滚动）；其余的内容多高就多高，太长才在里面滚
  const fixed = !!editing || (card.layout === 'compare' && card.artifacts.length === 2) || card.artifacts.some((a) => a.kind === 'diff');
  return (
    <div data-card className={full ? 'flex h-full flex-col' : `flex flex-col overflow-hidden rounded-xl border border-accent-dim ${fixed && !compact ? 'h-[min(520px,62vh)]' : ''}`}>
      <div className={`flex items-center gap-3 border-b border-line px-4 py-2 ${full ? '' : 'bg-panel2'}`}>
        <h2 className="font-semibold">{editing ? `编辑：${editing.action.label.replace(/^(直接)?编辑/, '')}` : card.title}</h2>
        <span className="flex-1" />
        {full && onFull && <button className="rounded-md px-2 py-0.5 text-xs text-mute hover:bg-panel2 hover:text-ink" onClick={() => onFull(false)}>还原</button>}
        {compact && onOpen && <button className="flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs text-mute hover:bg-bg hover:text-ink" onClick={onOpen}><PaneIcon />在侧栏查看</button>}
      </div>
      {card.why && !editing && (
        <div className="shrink-0 border-b border-line px-4 py-2 text-[13px] text-warn">
          <span className="font-medium">需要确认的原因：</span>{card.why}
        </div>
      )}
      {showSummary && !editing && <pre className="max-h-32 shrink-0 overflow-auto whitespace-pre-wrap border-b border-line px-4 py-2 font-mono text-xs text-mute">{card.summary}</pre>}

      {!compact && <div className={full || fixed ? 'min-h-0 flex-1' : 'max-h-[62vh] overflow-y-auto'}>
        {editing
          ? <Editor value={editing.content} onChange={(content) => setEditing({ ...editing, content })} />
          : <Artifacts artifacts={card.artifacts} layout={card.layout} version={version} />}
      </div>}

      {pending && (
        <div className="border-t border-line bg-panel2 p-4">
          <div className="mb-2 text-sm font-medium">{pending.action.label}</div>
          {pending.action.input === 'issues' && (
            <div className="mb-2 max-h-48 space-y-1.5 overflow-y-auto">
              {(card.issues ?? []).map((x, i) => (
                <label key={i} className="flex gap-2 text-sm">
                  <input type="checkbox" className="mt-1 accent-[var(--color-accent)]" checked={pending.issues.includes(x)}
                    onChange={(e) => setPending({ ...pending, issues: e.target.checked ? [...pending.issues, x] : pending.issues.filter((y) => y !== x) })} />
                  <span>{x}</span>
                </label>
              ))}
            </div>
          )}
          {!!pending.action.reasons?.length && (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="text-xs text-mute">原因（可选）</span>
              {pending.action.reasons.map((r) => (
                <button key={r} className={`rounded-full border px-2.5 py-0.5 text-xs ${pending.reason === r ? 'border-accent bg-accent-dim/30 text-accent' : 'border-line text-mute hover:text-ink'}`}
                  onClick={() => setPending({ ...pending, reason: pending.reason === r ? undefined : r })}>
                  {r}
                </button>
              ))}
            </div>
          )}
          {!pending.action.input ? null : pending.action.input === 'back' ? (
            <div className="flex flex-wrap gap-2">
              {(card.backTo ?? []).map((st) => (
                <button key={st} className={`${btn} border border-line hover:border-accent-dim`} disabled={busy} onClick={() => submit({ key: pending.action.key, stage: st })}>
                  回到 {card.stageNames?.[st] ?? st}，从该步骤重新运行
                </button>
              ))}
            </div>
          ) : (
            <textarea autoFocus className="h-20 w-full rounded-md border border-line bg-bg p-3 text-sm outline-none focus:border-accent-dim" placeholder={pending.action.inputPrompt}
              value={pending.text} onChange={(e) => setPending({ ...pending, text: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Enter' && e.metaKey) confirmPending(); }} />
          )}
          <div className="mt-2 flex justify-end gap-2">
            <button className={`${btn} text-mute hover:text-ink`} onClick={() => setPending(null)}>取消</button>
            {pending.action.input !== 'back' && (
              <button className={`${btn} bg-accent font-medium text-bg`} onClick={confirmPending}
                disabled={busy || (pending.action.input === 'text' && !pending.text.trim()) || (pending.action.input === 'issues' && !pending.issues.length && !pending.text.trim())}>
                提交
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-t border-line px-3.5 py-2.5">
        {editing ? (
          <>
            <button className={`${btn} bg-accent font-medium text-bg hover:brightness-110`} disabled={busy} onClick={saveEdit}>保存</button>
            <button className={`${btn} border border-line text-mute hover:text-ink`} onClick={() => setEditing(null)}>放弃修改</button>
          </>
        ) : card.actions.map((a, i) => (
          <button key={a.key} disabled={busy}
            className={`${btn} ${i === 0 ? 'bg-accent text-bg hover:opacity-85'
              : a.danger ? 'border border-bad/50 text-bad hover:bg-bad/10'
              : pending?.action.key === a.key ? 'border border-accent text-accent'
              : 'border border-accent-dim text-ink hover:bg-panel2'}`}
            onClick={() => click(a)}>
            {a.label}
          </button>
        ))}
      </div>
    </div>
  );
}
