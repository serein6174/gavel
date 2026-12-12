import { useEffect, useState } from 'react';
import type { AgentAssign } from '../../../src/settings.ts';
import { api } from '../api.ts';

const DEFAULT: AgentAssign = { brief: 'claude', planA: 'claude', planB: 'codex', review: 'claude', exec: 'claude', verify: 'codex' };
const ROLES: { key: keyof AgentAssign; label: string }[] = [
  { key: 'brief', label: '01 创意' },
  { key: 'planA', label: '02 规划 A' },
  { key: 'planB', label: '02 规划 B' },
  { key: 'review', label: '03 评审' },
  { key: 'exec', label: '04 主笔' },
  { key: 'verify', label: '05 复核' },
];

export function NewRun({ onCreated }: { onCreated: (id: string) => void }) {
  const [repo, setRepo] = useState('');
  const [request, setRequest] = useState('');
  const [agents, setAgents] = useState<AgentAssign>(DEFAULT);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.getSettings().then((s) => s.defaultAgents && setAgents(s.defaultAgents));
  }, []);

  const start = async () => {
    setBusy(true);
    setError('');
    try {
      onCreated(await api.newRun(repo, request, agents));
    } catch (e: any) {
      setError(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
      setBusy(false);
    }
  };

  const field = 'w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent-dim';
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-6 p-8">
        <h1 className="text-xl font-semibold">新建运行</h1>
        <div>
          <label className="mb-1.5 block text-sm text-mute">仓库</label>
          <div className="flex gap-2">
            <input className={field} placeholder="/Users/you/workspace/project" value={repo} onChange={(e) => setRepo(e.target.value)} />
            <button className="shrink-0 rounded-md border border-line px-3 text-sm hover:border-accent-dim" onClick={async () => { const p = await api.pickRepo(); if (p) setRepo(p); }}>
              选择…
            </button>
          </div>
        </div>
        <div>
          <label className="mb-1.5 block text-sm text-mute">需求</label>
          <textarea className={`${field} h-36 resize-none`} placeholder="想在这个仓库里做什么？可以写得粗一点，创意阶段会和你聊清楚。" value={request} onChange={(e) => setRequest(e.target.value)} />
        </div>
        <div>
          <label className="mb-1.5 block text-sm text-mute">模型分工</label>
          <div className="grid grid-cols-3 gap-2">
            {ROLES.map((r) => (
              <div key={r.key} className="flex items-center justify-between rounded-md border border-line bg-panel px-3 py-2 text-sm">
                <span>{r.label}</span>
                <select className="bg-transparent text-accent outline-none" value={agents[r.key]} onChange={(e) => setAgents({ ...agents, [r.key]: e.target.value as 'claude' | 'codex' })}>
                  <option value="claude">claude</option>
                  <option value="codex">codex</option>
                </select>
              </div>
            ))}
          </div>
          {agents.exec === agents.verify && <p className="mt-2 text-xs text-warn">主笔和复核是同一个模型，交叉审查会打折扣。</p>}
          {agents.planA === agents.planB && <p className="mt-1 text-xs text-warn">两个规划者是同一个模型，方案容易趋同。</p>}
        </div>
        {error && <p className="text-sm text-bad">{error}</p>}
        <button className="rounded-md bg-accent px-5 py-2 text-sm font-medium text-bg hover:brightness-110 disabled:opacity-40" disabled={busy || !repo.trim() || !request.trim()} onClick={start}>
          开始
        </button>
      </div>
    </div>
  );
}
