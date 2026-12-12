import { useEffect, useState } from 'react';
import type { TemplateView } from '../../../src/view.ts';
import { api } from '../api.ts';
import { Flow } from './Flow.tsx';

const clean = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function NewRun({ onCreated }: { onCreated: (id: string) => void }) {
  const [repo, setRepo] = useState('');
  const [request, setRequest] = useState('');
  const [templates, setTemplates] = useState<TemplateView[]>([]);
  const [templateId, setTemplateId] = useState('default');
  // 每个模板各记各的模型选择，来回切换不丢
  const [picked, setPicked] = useState<Record<string, Record<string, string>>>({});
  const [models, setModels] = useState<{ name: string; tools: boolean }[]>([{ name: 'claude', tools: true }, { name: 'codex', tools: true }]);
  // 模板里除需求之外的参数，以及花费上限；同样每个模板各记各的
  const [params, setParams] = useState<Record<string, Record<string, string>>>({});
  const [budget, setBudget] = useState<Record<string, string>>({});
  const [check, setCheck] = useState<{ errors: string[]; warnings: string[] }>({ errors: [], warnings: [] });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.listTemplates().then(setTemplates, (e) => setError(clean(e)));
    api.listModels().then(setModels, () => {});
  }, []);

  const template = templates.find((t) => t.id === templateId);
  const roles: Record<string, string> = template ? { ...Object.fromEntries(template.roles.map((r) => [r.name, r.default])), ...picked[templateId] } : {};
  const rolesKey = JSON.stringify(roles);

  useEffect(() => {
    if (!template || template.error) return setCheck({ errors: [], warnings: [] });
    let live = true;
    api.checkRoles(templateId, roles).then((c) => live && setCheck(c), () => {});
    return () => { live = false; };
  }, [templateId, rolesKey, !!template]);

  const budgetText = budget[templateId];
  const budgetBad = budgetText !== undefined && budgetText.trim() !== '' && !(Number(budgetText) > 0);

  const start = async () => {
    setBusy(true);
    setError('');
    try {
      // 留空就是不限（传 0）；没动过输入框就用模板里写的
      onCreated(await api.newRun(repo, request, templateId, roles, { params: params[templateId], budgetUsd: budgetText === undefined ? undefined : budgetText.trim() ? Number(budgetText) : 0 }));
    } catch (e: any) {
      setError(clean(e));
      setBusy(false);
    }
  };

  const field = 'w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent-dim';
  const blocked = !!template?.error || check.errors.length > 0 || budgetBad;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-6 p-8">
        <h1 className="text-xl font-semibold">新建运行</h1>
        <div>
          <label className="mb-1.5 block text-sm text-mute">{template?.workspace === 'folder' ? '文件夹（参考材料放在里面，写好的文档也放回这里）' : '仓库'}</label>
          <div className="flex gap-2">
            <input className={field} placeholder={navigator.platform.startsWith('Win') ? 'C:\\Users\\you\\project' : '/Users/you/workspace/project'} value={repo} onChange={(e) => setRepo(e.target.value)} />
            <button className="shrink-0 rounded-md border border-line px-3 text-sm hover:border-accent-dim" onClick={async () => { const p = await api.pickRepo(); if (p) setRepo(p); }}>
              选择…
            </button>
          </div>
        </div>
        <div>
          <label className="mb-1.5 block text-sm text-mute">需求</label>
          <textarea className={`${field} h-36 resize-none`} placeholder="想在这个仓库里做什么？可以写得粗一点，带创意步骤的流程会先和你聊清楚。" value={request} onChange={(e) => setRequest(e.target.value)} />
        </div>
        <div>
          <label className="mb-1.5 block text-sm text-mute">流程</label>
          <select aria-label="流程" className={field} value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}{t.builtin ? '' : '（自己的）'}{t.error ? '（有问题，不能用）' : ''}</option>)}
          </select>
          {template?.description && <p className="mt-1.5 text-xs text-mute">{template.description}</p>}
          {template && !template.error && template.outline?.length > 0 && <Flow outline={template.outline} className="mt-3 rounded-lg border border-line bg-bg p-2" />}
          {template?.error && <pre className="mt-2 whitespace-pre-wrap rounded-md border border-bad/40 bg-bad/10 p-3 text-xs text-bad">{template.error}</pre>}
        </div>
        {template && !template.error && (
          <div>
            <label className="mb-1.5 block text-sm text-mute">模型分工</label>
            <div className="grid grid-cols-3 gap-2">
              {template.roles.map((r) => (
                <div key={r.name} className="flex items-center justify-between rounded-md border border-line bg-panel px-3 py-2 text-sm">
                  <span>{r.label}</span>
                  <select className="bg-transparent text-accent outline-none" value={roles[r.name]}
                    onChange={(e) => setPicked({ ...picked, [templateId]: { ...picked[templateId], [r.name]: e.target.value } })}>
                    {models.map((m) => <option key={m.name} value={m.name}>{m.name}{m.tools ? '' : '（接口）'}</option>)}
                  </select>
                </div>
              ))}
            </div>
            {check.errors.map((x) => <p key={x} className="mt-2 text-xs text-bad">{x}</p>)}
            {check.warnings.map((x) => <p key={x} className="mt-2 text-xs text-warn">{x}</p>)}
          </div>
        )}
        {template && !template.error && (
          <div className="grid grid-cols-2 gap-4">
            {template.params.map((p) => (
              <div key={p.name}>
                <label className="mb-1.5 block text-sm text-mute">{p.label}</label>
                <input className={`${field} font-mono`} value={params[templateId]?.[p.name] ?? p.default ?? ''}
                  onChange={(e) => setParams({ ...params, [templateId]: { ...params[templateId], [p.name]: e.target.value } })} />
              </div>
            ))}
            <div>
              <label className="mb-1.5 block text-sm text-mute">花费上限（美元，留空不限）</label>
              <input aria-label="花费上限" className={field} inputMode="decimal" placeholder="不限" value={budget[templateId] ?? (template.budgetUsd ? String(template.budgetUsd) : '')}
                onChange={(e) => setBudget({ ...budget, [templateId]: e.target.value })} />
              {budgetBad && <p className="mt-1 text-xs text-bad">只写数字，比如 5</p>}
            </div>
          </div>
        )}
        {error && <p className="text-sm text-bad">{error}</p>}
        <button className="rounded-md bg-accent px-5 py-2 text-sm font-medium text-bg hover:brightness-110 disabled:opacity-40" disabled={busy || blocked || !template || !repo.trim() || !request.trim()} onClick={start}>
          开始
        </button>
      </div>
    </div>
  );
}
