// 运行页：从上到下是一条线程——你的需求、每一步谁做了什么、要你定的地方；输入框一直在底下。
import { useEffect, useRef, useState } from 'react';
import type { ProgressEvent } from '../../../src/desk.ts';
import type { RunView, StageArtifacts, StageView } from '../../../src/view.ts';
import { api } from '../api.ts';
import { Artifacts, CardPanel, PaneIcon, wantsRoom } from './CardPanel.tsx';
import { Flow } from './Flow.tsx';
import { Markdown } from './Markdown.tsx';
import { RunModels } from './RunModels.tsx';

const clean = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const VERB: Record<ProgressEvent['kind'], string> = {
  start: '模型', status: '状态', tool: '工具', cmd: '命令', file: '文件', text: '回复', preview: '回复中',
};
const eventTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function RunPage({ run }: { run: RunView }) {
  const canResume = run.status === 'paused' || run.status === 'error';
  const current = run.stages.find((s) => s.id === run.stage);
  const canChangeModels = !!run.editableRoles?.length && (canResume || run.status === 'chat' || (run.status === 'waiting' && current?.status === 'awaiting'));
  const [editingModels, setEditingModels] = useState(false);
  useEffect(() => { setEditingModels(false); }, [run.id, canChangeModels]);
  // 主笔动过手之后才有工作区可看
  const hasWorkspace = run.stages.some((s) => s.kind === 'execute' && s.status !== 'pending');
  // 侧栏里在看什么：'card' 是当前这张卡片要看的东西，其余是某一步当时的产出；null 是没开
  const [pane, setPane] = useState<string | null>(null);
  // 侧栏占满整个区域（对比两份方案、编辑时地方要大）
  const [wide, setWide] = useState(false);
  // 占满之后直接进入哪个编辑动作
  const [editKey, setEditKey] = useState<string | undefined>();
  // 侧栏的宽度（像素）。没拖过就用默认的一半左右；拖过的记下来，下次还是这么宽
  const [paneWidth, setPaneWidth] = useState<number | null>(() => Number(localStorage.getItem('gavel.paneWidth')) || null);
  const split = useRef<HTMLDivElement>(null);
  // 拖侧栏左边那条线来调宽度：左边的线程至少留 360，侧栏至少 320
  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const box = split.current!.getBoundingClientRect();
    const move = (ev: PointerEvent) => setPaneWidth(Math.round(Math.max(320, Math.min(box.width - 360, box.right - ev.clientX))));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      setPaneWidth((w) => { if (w) localStorage.setItem('gavel.paneWidth', String(w)); return w; });
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const bottom = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const card = run.card;
  // 来了一张有东西要看的卡片：侧栏自动打开
  useEffect(() => { setPane(card && wantsRoom(card) ? 'card' : null); setWide(false); setEditKey(undefined); }, [card?.title, run.stage]);
  const showCard = pane === 'card' && !!card;
  const editActions = card?.actions.filter((a) => a.input === 'edit') ?? [];
  // 点流程图上的一步：当前这一步看它的卡片，其余的看那一步当时的产出；再点一次关上
  const onView = (id: string) => {
    const target = id === run.stage && card ? 'card' : id;
    setWide(false);
    setPane((p) => (p === target ? null : target));
  };
  const close = () => { setPane(null); setWide(false); setEditKey(undefined); };

  // 有新内容时跟到底；用户往上翻了就不再跟
  useEffect(() => { if (follow.current) bottom.current?.scrollIntoView({ block: 'end' }); },
    [run.log.at(-1), run.chat.length, run.btw?.length, run.btw?.at(-1)?.a, run.card?.title, run.status, run.stage]);

  const shown = run.stages.filter((s) => s.status !== 'pending' || s.id === run.stage);
  const meta = [run.repoName, run.templateName, `接口 $${(run.costApiUsd ?? 0).toFixed(2)}${run.unpricedModels?.length ? `（${run.unpricedModels.join('、')} 价格未知，未计入）` : ''} · 订阅折算 $${Math.max(0, run.costUsd - (run.costApiUsd ?? 0)).toFixed(2)}${run.budgetUsd ? ` · 上限 $${run.budgetUsd.toFixed(2)}` : ''}`].filter(Boolean).join(' · ');

  return (
    <div className="flex h-full flex-col">
      <header className="flex min-h-[49px] items-center gap-3 border-b border-line px-5 py-2">
        <h1 className="truncate text-sm font-semibold" title={run.request}>{run.request.split('\n')[0] || run.repoName}</h1>
        <span className="shrink-0 whitespace-nowrap text-xs text-mute">{meta}</span>
        <span className="flex-1" />
        {canChangeModels && <button className="shrink-0 rounded-lg border border-line px-3 py-1 text-[13px] hover:border-accent-dim" onClick={() => setEditingModels(!editingModels)}>更换模型</button>}
        {hasWorkspace && <button className="shrink-0 rounded-lg px-3 py-1 text-[13px] text-mute hover:text-ink" onClick={() => api.openPath(run.worktree).catch(() => {})}>打开工作区</button>}
        {canResume && <button className="shrink-0 rounded-lg bg-accent px-3 py-1 text-[13px] text-bg hover:opacity-85" onClick={() => api.resume(run.id)}>{run.status === 'error' ? '重试本阶段' : '继续'}</button>}
      </header>
      {editingModels && canChangeModels && <RunModels run={run} onClose={() => setEditingModels(false)} />}

      {/* 老版本的主进程还没有给流程结构时先不画 */}
      {run.outline?.length > 0 && (
        <div className="border-b border-line px-5 pt-3">
          <Flow outline={run.outline} live={{ stages: run.stages, current: run.stage, status: run.status, roles: run.roles, viewing: pane && pane !== 'card' ? pane : undefined, onView }} />
        </div>
      )}

      <div ref={split} className="flex min-h-0 flex-1">
        {/* 侧栏占满的时候线程让位 */}
        <div className={`min-w-0 flex-1 flex-col ${pane && wide ? 'hidden' : 'flex'}`}>
      <div className="min-h-0 flex-1 overflow-y-auto" onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
          <div className="mx-auto max-w-[880px] space-y-6 px-7 pb-6 pt-6">
            <Bubble text={run.request} />
            {shown.map((s) => (
              <StageBlock key={s.id} run={run} stage={s} isCurrent={s.id === run.stage} onOpen={() => { setWide(false); setPane(s.id); }}
                cardProps={{ compact: !!card && wantsRoom(card), onOpen: () => setPane('card'), onWide: (key) => { setPane('card'); setWide(true); setEditKey(key); } }} />
            ))}

            {run.status === 'done' && <Note text={run.workspaceKind === 'folder'
              ? (run.merged ? '已完成，成稿已放回文件夹。' : '已完成。成稿在工作副本中，可点击右上角「打开工作区」查看。')
              : (run.merged ? '已完成并合并。' : `已完成。改动在分支 ${run.branch}。`)} />}
            {run.error && <div className="rounded-lg border border-bad/40 bg-bad/10 px-4 py-2 text-[13px] text-bad"><b className="font-medium">出错：</b>{run.error}</div>}
            {canResume && current && (
              <div className="flex items-center gap-3 rounded-lg border border-line bg-panel2 px-4 py-2.5 text-[13px]">
                <span className="min-w-0 flex-1 text-mute">{run.status === 'error' ? '上次运行因出错中断。' : '运行已暂停（例如应用重启）。'}已有内容均已保留，可从「{current.name}」继续。</span>
                <button className="shrink-0 rounded-lg bg-accent px-3 py-1 text-bg hover:opacity-85" onClick={() => api.resume(run.id)}>{current.kind === 'chat' ? '继续对话' : '继续'}</button>
              </div>
            )}

            {(run.btw ?? []).map((m, i) => (
              <div key={`b${i}`} className="space-y-6">
                <Bubble text={m.q} />
                <div data-btw>
                  <Who name="提问" sub={`${m.model} · 只读，不影响正在进行的流程`} />
                  {m.a ? <Markdown text={m.a} /> : m.error ? <div className="text-[13px] text-bad">{m.error}</div> : <div className="pulse text-[13px] text-mute">思考中…</div>}
                </div>
              </div>
            ))}
            <div ref={bottom} />
          </div>
        </div>
          <Composer run={run} current={current} />
        </div>

        {pane && (
          <aside data-pane className={`relative flex min-h-0 flex-col ${wide ? 'min-w-0 flex-1' : `shrink-0 border-l border-line ${paneWidth ? '' : 'w-[48%] min-w-[380px] max-w-[780px]'}`}`}
            style={!wide && paneWidth ? { width: paneWidth, maxWidth: 'calc(100% - 360px)' } : undefined}>
            {/* 左边这条线可以拖；双击回到默认宽度 */}
            {!wide && (
              <div data-pane-handle title="拖动调整宽度，双击恢复默认" onPointerDown={startDrag}
                onDoubleClick={() => { setPaneWidth(null); localStorage.removeItem('gavel.paneWidth'); }}
                className="absolute -left-[3px] top-0 z-10 h-full w-[6px] cursor-col-resize hover:bg-accent-dim" />
            )}
            {showCard && wide ? (
              <CardPanel run={run} card={card!} full onFull={() => { setWide(false); setEditKey(undefined); }} autoEdit={editKey} />
            ) : showCard ? (
              <>
                <PaneHead title={card!.title.replace(/^待确认：/, '')} sub="待确认，操作按钮在左侧" wide={wide} onWide={() => setWide(true)} onClose={close}
                  // 这张卡片里有可以直接改的文稿：只有一份时在这里给个入口，多份的在左边卡片上分别点
                  onEdit={editActions.length === 1 ? () => { setWide(true); setEditKey(editActions[0].key); } : undefined} />
                <div className="min-h-0 flex-1"><Artifacts artifacts={card!.artifacts} /></div>
              </>
            ) : (
              <Reader run={run} stage={pane} wide={wide} onWide={() => setWide(!wide)} onClose={close} />
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

// 侧栏顶上的一行：在看什么、占满、关上
function PaneHead({ title, sub, wide, onWide, onClose, onEdit }: { title: string; sub?: string; wide: boolean; onWide: () => void; onClose: () => void; onEdit?: () => void }) {
  const btn = 'flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-mute hover:bg-panel2 hover:text-ink';
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2">
      <span className="truncate font-semibold">{title}</span>
      {sub && <span className="truncate text-xs text-mute">{sub}</span>}
      <span className="flex-1" />
      {onEdit && <button className={btn} onClick={onEdit}>✎ 编辑</button>}
      <button className={btn} onClick={onWide}>{wide ? '还原' : '最大化'}</button>
      <button className={btn} title="关闭侧栏" onClick={onClose}>关闭</button>
    </div>
  );
}

const Bubble = ({ text }: { text: string }) => (
  <div className="ml-auto w-fit max-w-[78%] whitespace-pre-wrap rounded-[14px] bg-panel2 px-3.5 py-2">{text}</div>
);
const Who = ({ name, sub }: { name: string; sub?: string }) => (
  <div className="mb-1 flex items-baseline gap-2"><b className="font-semibold">{name}</b>{sub && <small className="text-xs text-mute">{sub}</small>}</div>
);
const Note = ({ text, tone = 'text-mute' }: { text: string; tone?: string }) => (
  <div className={`border-l-2 border-accent-dim py-px pl-3 text-[13px] ${tone}`}>{text}</div>
);

function Activity({ ev }: { ev: ProgressEvent }) {
  return (
    <div className="grid grid-cols-[auto_3em_minmax(0,1fr)] gap-2 text-xs leading-relaxed">
      <time dateTime={ev.at} className="font-mono tabular-nums text-mute">{eventTime.format(Date.parse(ev.at))}</time>
      <span className="text-mute">{VERB[ev.kind]}</span>
      <span className={`whitespace-pre-wrap break-words text-ink/85 ${['cmd', 'file', 'tool'].includes(ev.kind) ? 'font-mono' : ''}`}>{ev.text}</span>
    </div>
  );
}

// 线程里的一步：谁做的、做了什么、产出（折着）、要你定的卡片
function StageBlock({ run, stage, isCurrent, onOpen, cardProps }: { run: RunView; stage: StageView; isCurrent: boolean; onOpen: () => void; cardProps: { compact: boolean; onOpen: () => void; onWide: (editKey: string) => void } }) {
  const log = run.log.filter((e) => e.stage === stage.id);
  const [expanded, setExpanded] = useState(false);
  const notices = run.notices.filter((n) => n.stage === stage.id);
  const running = isCurrent && run.status === 'running';
  const card = isCurrent ? run.card : undefined;
  const hasOutput = stage.kind !== 'deliver' && (stage.status === 'final' || stage.status === 'stale' || stage.status === 'awaiting');
  const state = stage.status === 'final' ? '已确认' : stage.status === 'stale' ? '上游已变更，需重新运行' : running ? '进行中' : card ? '待确认' : '';
  // 走完的步骤只留最后几条动作，免得线程太长
  const acts = expanded ? log : log.slice(running ? -14 : -4);
  const latest = log.at(-1);
  const activity = latest?.kind === 'status' ? latest.text
    : latest?.kind === 'cmd' ? '等待命令结束'
    : latest?.kind === 'preview' ? '正在接收模型回复'
    : '等待下一条活动';

  return (
    <div data-block={stage.id} className="scroll-mt-4">
      <Who name={stage.name} sub={[stage.desc, state].filter(Boolean).join(' · ')} />
      {stage.kind === 'chat' && run.chat.slice(1).map((m, i) => (
        m.who === 'me' ? <div key={i} className="my-4"><Bubble text={m.text} /></div> : <div key={i} className="my-2"><Markdown text={m.text} /></div>
      ))}
      {stage.kind !== 'chat' && (acts.length > 0 || running) && (
        <section aria-label={`${stage.name}的活动`} className="mt-2 space-y-2 rounded-lg border border-line bg-panel px-3 py-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-mute">
            <span className="font-medium text-ink">{running ? '实时活动' : '活动记录'}</span>
            {running && <span className="flex items-center gap-2"><span className="pulse h-[7px] w-[7px] rounded-full bg-go" />{activity}</span>}
            {(log.length > acts.length || expanded) && <button className="ml-auto underline hover:text-ink" type="button"
              aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起较早活动' : `展开较早的 ${log.length - acts.length} 条`}</button>}
          </div>
          <div className="space-y-1">{acts.map((e, i) => <Activity key={i} ev={e} />)}</div>
        </section>
      )}
      {running && stage.kind === 'chat' && <div className="mt-1 flex items-center gap-2 text-[13px] text-mute"><span className="pulse h-[7px] w-[7px] rounded-full bg-go" />模型思考中…</div>}
      {notices.slice(-3).map((n, i) => <div key={i} className="mt-1.5"><Note text={n.text} tone={n.level === 'error' ? 'text-bad' : n.level === 'warn' ? 'text-warn' : 'text-mute'} /></div>)}

      {hasOutput && !card && <button className="mt-1 flex items-center gap-1.5 text-[13px] text-mute hover:text-ink" onClick={onOpen}><PaneIcon />查看产出</button>}
      {card && <div className="mt-2"><CardPanel run={run} card={card} {...cardProps} /></div>}
    </div>
  );
}

// 侧栏里看某一步当时的产出
function Reader({ run, stage, wide, onWide, onClose }: { run: RunView; stage: string; wide: boolean; onWide: () => void; onClose: () => void }) {
  const [data, setData] = useState<StageArtifacts | null>(null);
  useEffect(() => { setData(null); api.stageArtifacts(run.id, stage).then(setData); }, [run.id, stage]);
  const name = run.stages.find((s) => s.id === stage)?.name ?? stage;
  return (
    <div data-output={stage} className="flex min-h-0 flex-1 flex-col">
      <PaneHead title={name} sub="历史产出" wide={wide} onWide={onWide} onClose={onClose} />
      <div className="min-h-0 flex-1">
        {!data ? <div className="p-5 text-[13px] text-mute">加载中…</div>
          // 并排对比要地方：占满了才并排，侧栏里用标签页切换
          : data.artifacts.length ? <Artifacts artifacts={data.artifacts} layout={wide ? data.layout : undefined} />
          : <div className="p-5 text-[13px] text-mute">该步骤暂无产出</div>}
      </div>
    </div>
  );
}

// 底下的输入框。对话那一步轮到你时是回复模型；其余时候是「顺便问一句」，不影响流程
function Composer({ run, current }: { run: RunView; current?: StageView }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const chatting = run.status === 'chat';
  const inChat = current?.kind === 'chat' && !run.card;
  const asking = (run.btw ?? []).some((m) => !m.a && !m.error);
  // 对话那一步模型还在想的时候先别发，免得和它的回复岔开
  const blocked = inChat && !chatting;

  const send = () => {
    const t = text.trim();
    if (!t || blocked) return;
    setText('');
    setError('');
    if (chatting) return void api.chat(run.id, t).catch((e) => setError(clean(e)));
    if (asking) return;
    // 主进程是老版本时还没有这个功能
    if (!api.btw) return setError('重启应用后可用');
    api.btw(run.id, t).catch((e) => setError(clean(e)));
  };

  const placeholder = chatting ? '回复模型…（回车发送，⇧回车换行）'
    : blocked ? (run.status === 'running' ? '等待模型回复…' : '请先点击上方的「继续对话」')
    : run.status === 'running' ? '模型运行中，可在此提问…'
    : '提问…';
  return (
    <div className="shrink-0 px-7 pb-4">
      <div className="mx-auto max-w-[824px] rounded-2xl border border-accent-dim bg-bg px-3 pb-2 pt-2.5 shadow-[0_2px_12px_rgba(0,0,0,.04)]">
        <textarea aria-label={chatting ? '回复模型' : '提问'} rows={1} className="block max-h-40 min-h-[26px] w-full resize-none bg-transparent px-1 outline-none placeholder:text-faint disabled:opacity-60"
          placeholder={placeholder} disabled={blocked} value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
        <div className="mt-1 flex items-center gap-2">
          <span className="px-1 text-xs text-mute">{chatting || inChat ? `和${current?.name ?? ''}的模型对话` : '提问不影响流程'}</span>
          <span className="flex-1" />
          {inChat && (
            <button className="rounded-lg border border-accent-dim px-3 py-1 text-[13px] hover:bg-panel2 disabled:opacity-40" disabled={!chatting} onClick={() => api.chat(run.id, null)}>
              确定方向，生成简报
            </button>
          )}
          <button aria-label="发送" className="grid h-[30px] w-[30px] place-items-center rounded-full bg-accent text-[15px] leading-none text-bg disabled:opacity-30" disabled={!text.trim() || blocked || (!chatting && asking)} onClick={send}>↑</button>
        </div>
      </div>
      {error && <div className="mx-auto mt-1 max-w-[824px] text-xs text-bad">{error}</div>}
    </div>
  );
}
