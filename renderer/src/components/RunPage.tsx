import { useEffect, useState } from 'react';
import type { RunView, StageArtifacts } from '../../../src/view.ts';
import { api, stageLabel, STATUS_TEXT } from '../api.ts';
import { Artifacts, CardPanel } from './CardPanel.tsx';
import { ChatPanel } from './ChatPanel.tsx';
import { LogPanel } from './LogPanel.tsx';
import { Pipeline } from './Pipeline.tsx';

const STATUS_COLOR: Record<string, string> = {
  running: 'text-accent', waiting: 'text-accent', chat: 'text-accent', paused: 'text-mute', error: 'text-bad', done: 'text-accent-dim',
};

export function RunPage({ run }: { run: RunView }) {
  const canResume = run.status === 'paused' || run.status === 'error';
  const current = run.stages.find((s) => s.id === run.stage);
  // 对话积木在没出卡片前显示对话；其余时间有卡片就显示卡片
  const showChat = current?.kind === 'chat' && !run.card;
  // 主笔动过手之后才有工作区可看
  const hasWorkspace = run.stages.some((s) => s.kind === 'execute' && s.status !== 'pending');
  const [viewing, setViewing] = useState<string | null>(null);
  // 点当前阶段等于回到当前
  const onView = (st: string) => setViewing(st === run.stage ? null : st);

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-start gap-4 px-6 pb-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-3">
            <h1 className="text-lg font-semibold">{run.repoName}</h1>
            {run.templateName && <span className="rounded border border-line px-1.5 py-0.5 text-xs text-mute">{run.templateName}</span>}
            <span className={`text-sm ${STATUS_COLOR[run.status]}`}>{STATUS_TEXT[run.status]}</span>
            <span className="text-xs text-mute">${run.costUsd.toFixed(2)}{run.budgetUsd ? ` / 上限 $${run.budgetUsd.toFixed(2)}` : ''}</span>
          </div>
          <p className="mt-0.5 truncate text-sm text-mute" title={run.request}>{run.request}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          {canResume && (
            <button className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-bg hover:brightness-110" onClick={() => api.resume(run.id)}>
              {run.status === 'error' ? '重试本阶段' : '继续'}
            </button>
          )}
          {hasWorkspace && (
            <button className="rounded-md border border-line px-3 py-1.5 text-sm text-mute hover:text-ink" onClick={() => api.openPath(run.worktree).catch(() => {})}>
              打开工作区
            </button>
          )}
        </div>
      </header>
      <Pipeline run={run} viewing={viewing ?? undefined} onView={onView} />
      {run.error && (
        <div className="mx-6 mt-3 rounded-md border border-bad/40 bg-bad/10 px-4 py-2 text-sm text-bad">
          <span className="font-medium">出错：</span>{run.error}
        </div>
      )}
      <div className="flex min-h-0 flex-1 gap-4 p-4 px-6">
        <section className="min-w-0 flex-1 overflow-hidden rounded-lg border border-line bg-panel">
          {viewing ? <History run={run} stage={viewing} onClose={() => setViewing(null)} />
            : run.card ? <CardPanel run={run} card={run.card} /> : showChat ? <ChatPanel run={run} /> : <Idle run={run} />}
        </section>
        <aside className="hidden w-80 shrink-0 overflow-hidden rounded-lg border border-line bg-panel lg:block">
          <LogPanel run={run} />
        </aside>
      </div>
    </div>
  );
}

function Idle({ run }: { run: RunView }) {
  const text =
    run.status === 'running' ? '模型正在干活，右侧是实时进度。轮到你时这里会出现决策卡。'
    : run.status === 'paused' ? '这个运行已暂停，点右上角「继续」从当前阶段接着跑。'
    : run.status === 'done' ? (run.workspaceKind === 'folder'
      ? (run.merged ? '已完成，成稿已经放回文件夹。' : '已完成。成稿在工作副本里，点右上角「打开工作区」能看到。')
      : (run.merged ? '已完成并合并。' : `已完成。改动在分支 ${run.branch}。`))
    : '';
  return <div className="flex h-full items-center justify-center p-8 text-sm text-mute">{text}</div>;
}

function History({ run, stage, onClose }: { run: RunView; stage: string; onClose: () => void }) {
  const [data, setData] = useState<StageArtifacts | null>(null);
  useEffect(() => { setData(null); api.stageArtifacts(run.id, stage).then(setData); }, [run.id, stage]);
  // 当前卡片支持回退到这一步时，提供「从这里重跑」
  const back = run.card?.actions.find((a) => a.input === 'back');
  const canBack = back && run.card?.backTo?.includes(stage);
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-line px-5 py-3">
        <h2 className="font-semibold">{stageLabel(run, stage)}<span className="ml-2 text-sm font-normal text-mute">历史产出</span></h2>
        <div className="ml-auto flex gap-2">
          {canBack && (
            <button className="rounded-md border border-warn/50 px-3 py-1.5 text-sm text-warn hover:bg-warn/10"
              onClick={() => { if (confirm(`回到「${run.stages.find((s) => s.id === stage)?.name ?? stage}」重跑？这一步之后的产出会作废。`)) { api.answer(run.id, { key: back!.key, stage }); onClose(); } }}>
              从这一步重跑
            </button>
          )}
          <button className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-bg" onClick={onClose}>回到当前</button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {!data ? <div className="p-6 text-sm text-mute">加载中…</div>
          : data.artifacts.length ? <Artifacts artifacts={data.artifacts} layout={data.layout} />
          : <div className="p-6 text-sm text-mute">这一步还没有产出</div>}
      </div>
    </div>
  );
}
