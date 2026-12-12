import type { RunView } from '../../../src/view.ts';
import { api, STATUS_TEXT } from '../api.ts';
import { CardPanel } from './CardPanel.tsx';
import { ChatPanel } from './ChatPanel.tsx';
import { LogPanel } from './LogPanel.tsx';
import { Pipeline } from './Pipeline.tsx';

const STATUS_COLOR: Record<string, string> = {
  running: 'text-accent', waiting: 'text-accent', chat: 'text-accent', paused: 'text-mute', error: 'text-bad', done: 'text-accent-dim',
};

export function RunPage({ run }: { run: RunView }) {
  const canResume = run.status === 'paused' || run.status === 'error';
  // 创意阶段在没出卡片前显示对话；其余时间有卡片就显示卡片
  const showChat = run.stage === 'brief' && !run.card;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-start gap-4 px-6 pb-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-3">
            <h1 className="text-lg font-semibold">{run.repoName}</h1>
            <span className={`text-sm ${STATUS_COLOR[run.status]}`}>{STATUS_TEXT[run.status]}</span>
            <span className="text-xs text-mute">${run.costUsd.toFixed(2)}</span>
          </div>
          <p className="mt-0.5 truncate text-sm text-mute" title={run.request}>{run.request}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          {canResume && (
            <button className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-bg hover:brightness-110" onClick={() => api.resume(run.id)}>
              {run.status === 'error' ? '重试本阶段' : '继续'}
            </button>
          )}
          {run.stage !== 'brief' && (
            <button className="rounded-md border border-line px-3 py-1.5 text-sm text-mute hover:text-ink" onClick={() => api.openPath(run.worktree).catch(() => {})}>
              打开工作区
            </button>
          )}
        </div>
      </header>
      <Pipeline run={run} />
      {run.error && (
        <div className="mx-6 mt-3 rounded-md border border-bad/40 bg-bad/10 px-4 py-2 text-sm text-bad">
          <span className="font-medium">出错：</span>{run.error}
        </div>
      )}
      <div className="flex min-h-0 flex-1 gap-4 p-4 px-6">
        <section className="min-w-0 flex-1 overflow-hidden rounded-lg border border-line bg-panel">
          {run.card ? <CardPanel run={run} card={run.card} /> : showChat ? <ChatPanel run={run} /> : <Idle run={run} />}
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
    : run.status === 'done' ? (run.merged ? '已完成并合并。' : `已完成。改动在分支 ${run.branch}。`)
    : '';
  return <div className="flex h-full items-center justify-center p-8 text-sm text-mute">{text}</div>;
}
