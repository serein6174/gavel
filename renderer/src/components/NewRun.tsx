// 新建运行：一个输入框说清要做什么，下面选流程；选了哪个流程就画出它的图，模型直接在图上选。
import { useEffect, useState } from 'react';
import type { TemplateView } from '../../../src/view.ts';
import { api } from '../api.ts';
import { Flow } from './Flow.tsx';

const clean = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function NewRun({ onCreated, onManage }: { onCreated: (id: string) => void; onManage?: () => void }) {
  const [repo, setRepo] = useState('');
  const [request, setRequest] = useState('');
  const [templates, setTemplates] = useState<TemplateView[]>([]);
  const [templateId, setTemplateId] = useState('default');
  // 每个模板各记各的选择，来回切换不丢
  const [picked, setPicked] = useState<Record<string, Record<string, string>>>({});
  const [models, setModels] = useState<{ name: string; tools: boolean }[]>([{ name: 'claude', tools: true }, { name: 'codex', tools: true }]);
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
  const folder = template?.workspace === 'folder';

  useEffect(() => {
    if (!template || template.error) return setCheck({ errors: [], warnings: [] });
    let live = true;
    api.checkRoles(templateId, roles).then((c) => live && setCheck(c), () => {});
    return () => { live = false; };
  }, [templateId, rolesKey, !!template]);

  const budgetText = budget[templateId];
  const budgetBad = budgetText !== undefined && budgetText.trim() !== '' && !(Number(budgetText) > 0);
  const blocked = !!template?.error || check.errors.length > 0 || budgetBad;
  const ready = !busy && !blocked && !!template && !!repo.trim() && !!request.trim();

  const start = async () => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      // 文件夹还不存在、还不是仓库、还没有提交：说清楚要做什么，点了头再替你建好
      const need = await api.inspectWorkspace?.(repo, templateId);
      if (need && !need.ok) {
        if (!confirm(need.message)) return setBusy(false);
        await api.initWorkspace(repo, templateId);
      }
      // 上限留空就是不限（传 0）；没动过输入框就用模板里写的
      onCreated(await api.newRun(repo, request, templateId, roles, { params: params[templateId], budgetUsd: budgetText === undefined ? undefined : budgetText.trim() ? Number(budgetText) : 0 }));
    } catch (e: any) {
      setError(clean(e));
      setBusy(false);
    }
  };

  const small = 'rounded-lg border border-line bg-bg px-2.5 py-1 text-[13px] outline-none focus:border-accent-dim';
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[780px] px-7 pb-10">
        <h1 className="mb-5 mt-[9vh] text-center text-[22px] font-semibold">要做点什么？</h1>

        <div className="rounded-2xl border border-accent-dim px-4 pb-2.5 pt-3.5 shadow-[0_2px_12px_rgba(0,0,0,.04)]">
          <textarea aria-label="需求" className="block h-[76px] w-full resize-none bg-transparent text-[15px] outline-none placeholder:text-faint"
            placeholder="说清楚要做的事。粗一点也行，带「创意」这类对话步骤的流程会先和你聊清楚。" value={request} onChange={(e) => setRequest(e.target.value)} />
          <div className="mt-1 flex items-center gap-2">
            <input aria-label={folder ? '文件夹' : '仓库'} className={`min-w-0 flex-1 font-mono text-xs ${small}`} value={repo} onChange={(e) => setRepo(e.target.value)}
              placeholder={folder ? '在哪个文件夹里写（参考材料放里面，写好的也放回这里；不存在会新建）' : navigator.platform.startsWith('Win') ? 'C:\\Users\\you\\project' : '/Users/you/workspace/project'} />
            <button title="选一个已有的文件夹，或者在选择框里新建一个" className={`shrink-0 hover:bg-panel2 ${small}`} onClick={async () => { const p = await api.pickRepo(); if (p) setRepo(p); }}>选择或新建…</button>
            <button aria-label="开始" title="开始" className="grid h-[30px] shrink-0 place-items-center rounded-full bg-accent px-3.5 text-[13px] text-bg disabled:opacity-30" disabled={!ready} onClick={start}>开始</button>
          </div>
        </div>
        {error && <p className="mt-2 text-[13px] text-bad">{error}</p>}

        <div className="mb-2 mt-7 flex items-center gap-2.5">
          <b className="font-semibold">流程</b><span className="text-xs text-mute">决定有几步、谁来做、哪里叫你</span>
          <span className="flex-1" />
          {onManage && <button className="text-[13px] text-mute hover:text-ink" onClick={onManage}>管理流程</button>}
        </div>
        <div className="grid grid-cols-3 gap-2">
          {templates.map((t) => (
            <button key={t.id} data-template={t.id} disabled={!!t.error} onClick={() => setTemplateId(t.id)}
              className={`rounded-[10px] border px-3 py-2 text-left hover:bg-panel2 disabled:opacity-50 ${t.id === templateId ? 'border-ink' : 'border-line'}`}>
              <b className="block font-medium">{t.name}</b>
              <span className="line-clamp-1 text-xs text-mute">{t.error ? '有问题，不能用' : t.builtin ? (t.description ?? '') : '自己的'}</span>
            </button>
          ))}
        </div>

        {template?.error && <pre className="mt-3 whitespace-pre-wrap rounded-lg border border-bad/40 bg-bad/10 p-3 text-xs text-bad">{template.error}</pre>}
        {template && !template.error && (
          <>
            {template.description && <p className="mt-2.5 text-[13px] text-mute">{template.description}</p>}
            <div className="mt-2.5 rounded-xl bg-panel2 px-4 pb-3 pt-4">
              <Flow outline={template.outline ?? []} tone="soft" roles={roles} />
            </div>

            {/* 谁来做：每个角色一格，地方给够 */}
            <div className="mb-2 mt-6 flex items-center gap-2.5"><b className="font-semibold">谁来做</b><span className="text-xs text-mute">每个角色用哪个模型</span></div>
            <div className="grid grid-cols-3 gap-2.5">
              {template.roles.map((r) => (
                <label key={r.name} className="block rounded-[10px] border border-line px-3 pb-2 pt-2 focus-within:border-accent-dim">
                  <span className="block text-xs text-mute">{r.label}</span>
                  <span className="relative mt-0.5 block">
                    <select data-role-select={r.name} aria-label={r.label} className="w-full cursor-pointer appearance-none truncate bg-transparent py-0.5 pr-5 text-[14px] outline-none"
                      value={roles[r.name]} onChange={(e) => setPicked({ ...picked, [templateId]: { ...picked[templateId], [r.name]: e.target.value } })}>
                      {models.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
                    </select>
                    <span className="pointer-events-none absolute right-0 top-1/2 -translate-y-1/2 text-xs text-mute">▾</span>
                  </span>
                </label>
              ))}
            </div>
            {check.errors.map((x) => <p key={x} className="mt-2 text-xs text-bad">{x}</p>)}
            {check.warnings.map((x) => <p key={x} className="mt-2 text-xs text-warn">{x}</p>)}

            <div className="mt-4 grid grid-cols-2 gap-3">
              {template.params.map((p) => (
                <label key={p.name} className="block text-xs text-mute">
                  {p.label}
                  <input className={`mt-1 w-full font-mono text-ink ${small} py-1.5`} value={params[templateId]?.[p.name] ?? p.default ?? ''}
                    onChange={(e) => setParams({ ...params, [templateId]: { ...params[templateId], [p.name]: e.target.value } })} />
                </label>
              ))}
              <label className="block text-xs text-mute">
                花费上限（美元，留空不限）
                <input aria-label="花费上限" inputMode="decimal" placeholder="不限" className={`mt-1 w-full text-ink ${small} py-1.5`} value={budgetText ?? (template.budgetUsd ? String(template.budgetUsd) : '')}
                  onChange={(e) => setBudget({ ...budget, [templateId]: e.target.value })} />
                {budgetBad && <span className="mt-1 block text-bad">只写数字，比如 5</span>}
              </label>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
