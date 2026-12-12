// 通用决策卡（M1b）：产出原文展示 + 拍板按钮。M1c 再按阶段换成专门的渲染。
import { useEffect, useState } from 'react';
import type { Action, Artifact, DecisionCard } from '../../../src/desk.ts';
import type { RunView } from '../../../src/view.ts';
import { api, STAGE_NAMES } from '../api.ts';

function artifactPath(a: Artifact) {
  return a.kind === 'review' || a.kind === 'verify' ? a.md : a.path;
}

function ArtifactView({ a, version }: { a: Artifact; version: number }) {
  const [text, setText] = useState<string>('加载中…');
  useEffect(() => {
    api.readFile(artifactPath(a)).then(setText, (e) => setText(`读取失败：${e.message}`));
  }, [a, version]);
  return (
    <div className="flex min-h-0 flex-col rounded-md border border-line bg-bg">
      <div className="border-b border-line px-3 py-1.5 text-xs text-mute">{a.label}</div>
      <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap p-3 font-mono text-xs leading-relaxed">{text}</pre>
    </div>
  );
}

type Pending = { action: Action; text: string; issues: string[]; content?: string };

export function CardPanel({ run, card }: { run: RunView; card: DecisionCard }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => { setPending(null); setBusy(false); }, [card]);

  const submit = async (a: Parameters<typeof api.answer>[1]) => {
    setBusy(true);
    await api.answer(run.id, a);
  };

  const click = async (action: Action) => {
    if (action.danger && !confirm(`确定「${action.label}」？`)) return;
    if (!action.input) return submit({ key: action.key });
    const p: Pending = { action, text: '', issues: card.issues ?? [] };
    if (action.input === 'edit') p.content = await api.readFile(action.editPath!);
    setPending(p);
  };

  const confirmPending = async () => {
    if (!pending) return;
    const { action } = pending;
    if (action.input === 'edit') {
      await api.writeFile(action.editPath!, pending.content ?? '');
      setVersion((v) => v + 1);
      return submit({ key: action.key });
    }
    if (action.input === 'issues') return submit({ key: action.key, issues: pending.issues, text: pending.text });
    return submit({ key: action.key, text: pending.text });
  };

  const compare = card.layout === 'compare' && card.artifacts.length >= 2;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-line px-5 py-3">
        <h2 className="font-semibold text-accent">{card.title}</h2>
      </div>

      <div className={`min-h-0 flex-1 gap-3 overflow-auto p-4 ${compare ? 'grid grid-cols-2' : 'flex flex-col'}`}>
        {/* 简报卡的摘要就是简报全文，下面已经展示 */}
        {card.summary && card.stage !== 'brief' && (
          <pre className="shrink-0 whitespace-pre-wrap rounded-md border border-line bg-bg p-3 font-mono text-xs">{card.summary}</pre>
        )}
        {card.artifacts.map((a, i) => (
          <div key={i} className={compare ? 'min-h-0' : 'flex max-h-[70vh] min-h-48 shrink-0 flex-col'}>
            <ArtifactView a={a} version={version} />
          </div>
        ))}
      </div>

      {pending && (
        <div className="border-t border-line bg-panel2 p-4">
          <div className="mb-2 text-sm font-medium">{pending.action.label}</div>
          {pending.action.input === 'edit' && (
            <textarea className="h-64 w-full rounded-md border border-line bg-bg p-3 font-mono text-xs outline-none focus:border-accent-dim" value={pending.content} onChange={(e) => setPending({ ...pending, content: e.target.value })} />
          )}
          {pending.action.input === 'issues' && (
            <div className="mb-2 max-h-48 space-y-1 overflow-y-auto">
              {(card.issues ?? []).map((x, i) => (
                <label key={i} className="flex gap-2 text-sm">
                  <input type="checkbox" className="mt-1 accent-[var(--color-accent)]" checked={pending.issues.includes(x)}
                    onChange={(e) => setPending({ ...pending, issues: e.target.checked ? [...pending.issues, x] : pending.issues.filter((y) => y !== x) })} />
                  <span>{x}</span>
                </label>
              ))}
            </div>
          )}
          {pending.action.input === 'back' ? (
            <div className="flex flex-wrap gap-2">
              {(card.backTo ?? []).map((st) => (
                <button key={st} className="rounded-md border border-line px-3 py-1.5 text-sm hover:border-accent-dim" disabled={busy} onClick={() => submit({ key: pending.action.key, stage: st })}>
                  回到 {STAGE_NAMES[st]}
                </button>
              ))}
            </div>
          ) : (pending.action.input === 'text' || pending.action.input === 'issues') && (
            <textarea className="h-20 w-full rounded-md border border-line bg-bg p-3 text-sm outline-none focus:border-accent-dim" placeholder={pending.action.inputPrompt}
              value={pending.text} onChange={(e) => setPending({ ...pending, text: e.target.value })} />
          )}
          <div className="mt-2 flex justify-end gap-2">
            <button className="rounded-md px-3 py-1.5 text-sm text-mute hover:text-ink" onClick={() => setPending(null)}>取消</button>
            {pending.action.input !== 'back' && (
              <button className="rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-bg disabled:opacity-40" disabled={busy || (pending.action.input === 'text' && !pending.text.trim())} onClick={confirmPending}>
                {pending.action.input === 'edit' ? '保存' : '提交'}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-t border-line px-5 py-3">
        {card.actions.map((a, i) => (
          <button key={a.key} disabled={busy}
            className={`rounded-md px-3 py-1.5 text-sm transition disabled:opacity-40 ${
              i === 0 ? 'bg-accent font-medium text-bg hover:brightness-110'
              : a.danger ? 'border border-bad/50 text-bad hover:bg-bad/10'
              : 'border border-line text-ink hover:border-accent-dim'}`}
            onClick={() => click(a)}>
            {a.label}
          </button>
        ))}
      </div>
    </div>
  );
}
