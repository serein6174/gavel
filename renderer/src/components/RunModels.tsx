import { useEffect, useState } from 'react';
import type { GavelApi, RunView } from '../../../src/view.ts';
import { api } from '../api.ts';

export function RunModels({ run, onClose }: { run: RunView; onClose: () => void }) {
  const [models, setModels] = useState<Awaited<ReturnType<GavelApi['listModels']>>>([]);
  const [updates, setUpdates] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api.listModels().then(setModels, (e) => setError(String(e)));
  }, []);

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await api.changeRunModels(run.id, updates);
      onClose();
    } catch (e) {
      setError(String(e).replace(/^Error: Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-3 border-b border-line bg-panel px-5 py-4">
      <div className="flex flex-wrap gap-3">
        {run.editableRoles?.map(({ id, label, optional }) => {
          const selected = updates[id] ?? run.roles[id] ?? '';
          return (
            <label key={id} className="block text-xs text-mute">
              {label}
              <select className="mt-1 block max-w-64 rounded-md border border-line bg-bg px-2 py-1.5 text-sm text-ink"
                value={selected} disabled={saving} onChange={(e) => setUpdates({ ...updates, [id]: e.target.value })}>
                {optional && <option value="">不启用</option>}
                {selected && !models.some((m) => m.name === selected) && <option value={selected}>{selected}</option>}
                {models.filter((m) => m.available !== false).map((m) => <option key={m.name} value={m.name}>{m.label ?? m.name}</option>)}
              </select>
            </label>
          );
        })}
      </div>
      <p className="text-xs text-mute">更改只影响本次运行的后续调用。选择 API 模型会按该服务商计费。</p>
      {error && <p role="alert" className="whitespace-pre-wrap text-sm text-bad">{error}</p>}
      <div className="flex gap-2 text-sm">
        <button onClick={save} disabled={saving || !Object.entries(updates).some(([id, model]) => model !== run.roles[id])}
          className="rounded-md bg-accent px-3 py-1.5 text-bg disabled:opacity-40">保存模型</button>
        <button onClick={onClose} disabled={saving} className="rounded-md px-3 py-1.5 text-mute hover:text-ink">取消</button>
      </div>
    </section>
  );
}
