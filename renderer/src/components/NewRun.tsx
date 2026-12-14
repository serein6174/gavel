// 新建运行：一个输入框说清要做什么，下面选流程；选了哪个流程就画出它的图，模型直接在图上选。
import { useEffect, useState } from 'react';
import type { TemplateView } from '../../../src/view.ts';
import { api } from '../api.ts';
import type { OutlineNode } from '../../../src/template/outline.ts';
import { Flow } from './Flow.tsx';

function stagesOf(nodes: OutlineNode[]): Extract<OutlineNode, { type: 'stage' }>[] {
  return nodes.flatMap((node) => node.type === 'loop' ? stagesOf(node.children) : [node]);
}

const automaticAction: Record<string, string> = {
  chat: '根据需求直接生成并采用简报',
  split: '自动采用拆分结果',
  parallel: '把全部候选交给下一步',
  judge: '自动采用评审定稿',
  execute: '自动接受执行产出',
  verify: '按复核结论自动通过或退回',
  run: '按检查结果自动通过或退回',
};

const clean = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function NewRun({ onCreated, onManage }: { onCreated: (id: string) => void; onManage?: () => void }) {
  const [repo, setRepo] = useState('');
  const [request, setRequest] = useState('');
  const [templates, setTemplates] = useState<TemplateView[]>([]);
  const [templateId, setTemplateId] = useState('default');
  // 每个模板各记各的选择，来回切换不丢
  const [picked, setPicked] = useState<Record<string, Record<string, string>>>({});
  const [models, setModels] = useState<Awaited<ReturnType<typeof api.listModels>>>([]);
  // 流程默认的模型在这台机器上用不了时，换成能用的（只换没自己选过的角色）
  const [filled, setFilled] = useState<Record<string, Awaited<ReturnType<typeof api.fillRoles>>>>({});
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [params, setParams] = useState<Record<string, Record<string, string>>>({});
  const [decisions, setDecisions] = useState<Record<string, Record<string, string>>>({});
  const [budget, setBudget] = useState<Record<string, string>>({});
  const [check, setCheck] = useState<{ errors: string[]; warnings: string[] }>({ errors: [], warnings: [] });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const reloadTemplates = () => api.listTemplates().then(setTemplates, (e) => setError(clean(e)));
  useEffect(() => {
    reloadTemplates();
    api.listModels().then(setModels, () => {});
  }, []);

  const template = templates.find((t) => t.id === templateId);
  const mine = picked[templateId] ?? {};
  const pickedKey = JSON.stringify(mine);
  useEffect(() => {
    if (!template || template.error) return;
    let live = true;
    api.fillRoles(templateId, mine).then((f) => live && setFilled((x) => ({ ...x, [templateId]: f })), () => {});
    return () => { live = false; };
  }, [templateId, pickedKey, templates, models]);
  const roles: Record<string, string> = template ? { ...Object.fromEntries(template.roles.map((r) => [r.name, r.default])), ...filled[templateId]?.roles, ...mine } : {};
  const replaced = (filled[templateId]?.replaced ?? []).filter((x) => !(x.role in mine));
  const roleLabel = (r: string) => template?.roles.find((x) => x.name === r)?.label ?? r;
  const noModels = models.length > 0 && !models.some((m) => m.available !== false);
  // 存成这个流程的默认；恢复流程自带的
  const saveRoles = async () => { await api.saveRoles(templateId, roles).catch((e) => setError(clean(e))); setPicked({ ...picked, [templateId]: {} }); await reloadTemplates(); };
  const resetRoles = async () => { await api.resetRoles(templateId).catch((e) => setError(clean(e))); setPicked({ ...picked, [templateId]: {} }); await reloadTemplates(); };
  const rolesKey = JSON.stringify(roles);
  const folder = template?.workspace === 'folder';

  useEffect(() => {
    if (!template || template.error) return setCheck({ errors: [], warnings: [] });
    let live = true;
    api.checkRoles(templateId, roles).then((c) => live && setCheck(c), () => {});
    return () => { live = false; };
  }, [templateId, rolesKey, !!template]);

  const budgetText = budget[templateId];
  // 真实环境验收：记在本机，下次默认沿用
  const [pageCheck, setPageCheck] = useState(() => { try { return localStorage['gavel.pageCheck'] === '1'; } catch { return false; } });
  const budgetBad = budgetText !== undefined && budgetText.trim() !== '' && !(Number(budgetText) > 0);
  // 选了没有价格的接口模型：花费统计不到，设了上限也管不住它
  const unpriced = [...new Set(Object.values(roles))].filter((m) => models.find((x) => x.name === m)?.unpriced);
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
      onCreated(await api.newRun(repo, request, templateId, roles, { params: params[templateId], budgetUsd: budgetText === undefined ? undefined : budgetText.trim() ? Number(budgetText) : 0, pageCheck, decisionsByStage: decisions[templateId] }));
    } catch (e: any) {
      setError(clean(e));
      setBusy(false);
    }
  };

  const small = 'rounded-lg border border-line bg-bg px-2.5 py-1 text-[13px] outline-none focus:border-accent-dim';
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[780px] px-7 pb-10">
        <h1 className="mb-5 mt-[9vh] text-center text-[22px] font-semibold">描述你的需求</h1>

        <div className="rounded-2xl border border-accent-dim px-4 pb-2.5 pt-3.5 shadow-[0_2px_12px_rgba(0,0,0,.04)]">
          <textarea aria-label="需求" className="block h-[76px] w-full resize-none bg-transparent text-[15px] outline-none placeholder:text-faint"
            placeholder="描述要完成的任务。可以先写个大概，含对话步骤的流程会先与你确认细节。" value={request} onChange={(e) => setRequest(e.target.value)} />
          <div className="mt-1 flex items-center gap-2">
            <input aria-label={folder ? '文件夹' : '仓库'} className={`min-w-0 flex-1 font-mono text-xs ${small}`} value={repo} onChange={(e) => setRepo(e.target.value)}
              placeholder={folder ? '写作所用的文件夹（参考材料放在其中，成稿也保存到这里；不存在时自动新建）' : navigator.platform.startsWith('Win') ? 'C:\\Users\\you\\project' : '/Users/you/workspace/project'} />
            <button title="选择已有文件夹，或在对话框中新建" className={`shrink-0 hover:bg-panel2 ${small}`} onClick={async () => { const p = await api.pickRepo(); if (p) setRepo(p); }}>选择或新建…</button>
            <button aria-label="开始" title="开始" className="grid h-[30px] shrink-0 place-items-center rounded-full bg-accent px-3.5 text-[13px] text-bg disabled:opacity-30" disabled={!ready} onClick={start}>开始</button>
          </div>
        </div>
        {error && <p className="mt-2 text-[13px] text-bad">{error}</p>}

        <div className="mb-2 mt-7 flex items-center gap-2.5">
          <b className="font-semibold">流程</b><span className="text-xs text-mute">决定步骤、执行模型和确认节点</span>
          <span className="flex-1" />
          {onManage && <button className="text-[13px] text-mute hover:text-ink" onClick={onManage}>管理流程</button>}
        </div>
        <div className="grid grid-cols-3 gap-2">
          {templates.map((t) => (
            <button key={t.id} data-template={t.id} disabled={!!t.error} onClick={() => setTemplateId(t.id)}
              className={`rounded-[10px] border px-3 py-2 text-left hover:bg-panel2 disabled:opacity-50 ${t.id === templateId ? 'border-ink' : 'border-line'}`}>
              <b className="block font-medium">{t.name}</b>
              <span className="line-clamp-1 text-xs text-mute">{t.error ? '有错误，无法使用' : t.builtin ? (t.description ?? '') : '自定义'}</span>
            </button>
          ))}
        </div>

        {template?.error && <pre className="mt-3 whitespace-pre-wrap rounded-lg border border-bad/40 bg-bad/10 p-3 text-xs text-bad">{template.error}</pre>}
        {template && !template.error && (
          <>
            {template.description && <p className="mt-2.5 text-[13px] text-mute">{template.description}</p>}
            {/* 流程图比上面的输入框宽：每一步里要放得下选模型的下拉框，所以向两边伸出去 */}
            <div className="relative left-1/2 mt-2.5 w-[min(1060px,calc(100vw-300px))] -translate-x-1/2 rounded-xl bg-panel2 px-5 pb-3 pt-5">
              <Flow outline={template.outline ?? []} tone="soft" pick={{ roles, models: models.filter((m) => m.available !== false), onPick: (r, m) => setPicked({ ...picked, [templateId]: { ...picked[templateId], [r]: m } }) }} />
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-mute">
              <span>为每一步选择具体模型，或跟随 CLI 默认。只列出这台电脑上能用的。</span>
              <span className="flex-1" />
              {Object.keys(mine).length > 0 && <button type="button" className="shrink-0 hover:text-ink" title="下次新建时默认用这一套" onClick={saveRoles}>保存为这个流程的默认</button>}
              {template.rolesSaved && <button type="button" className="shrink-0 hover:text-ink" title="丢掉存过的选择，用流程自带的模型" onClick={resetRoles}>恢复流程自带的模型</button>}
              <button type="button" disabled={refreshingModels} className="shrink-0 hover:text-ink disabled:opacity-50" onClick={async () => {
                setRefreshingModels(true);
                try { setModels(await api.listModels(true)); }
                catch (e) { setError(clean(e)); }
                finally { setRefreshingModels(false); }
              }}>{refreshingModels ? '刷新中…' : '刷新模型列表'}</button>
            </div>
            {noModels && <p className="mt-2 text-xs text-bad">这台电脑上还没有能用的模型：装好并登录 claude、codex、gemini 命令行之一，或在「设置」里添加 API 服务商。</p>}
            {replaced.length > 0 && <p className="mt-2 text-xs text-warn">流程默认的 {[...new Set(replaced.map((x) => x.from))].join('、')} 在这台电脑上用不了，已替换：{replaced.map((x) => `「${roleLabel(x.role)}」→ ${x.to}`).join('，')}。可以在图上改。</p>}
            {check.errors.map((x) => <p key={x} className="mt-2 text-xs text-bad">{x}</p>)}
            {check.warnings.map((x) => <p key={x} className="mt-2 text-xs text-warn">{x}</p>)}

            <fieldset className="mt-4 rounded-xl border border-line px-3 pb-3">
              <legend className="px-1 text-sm font-medium">运行前设置拍板</legend>
              <div className="grid grid-cols-2 gap-2">
                {stagesOf(template.outline ?? []).map((stage) => (
                  <label key={stage.id} className="text-xs text-mute">
                    {stage.name}
                    <select data-decision-stage={stage.id} className={`mt-1 w-full text-ink ${small}`}
                      value={decisions[templateId]?.[stage.id] ?? ''}
                      onChange={(e) => {
                        const stages = { ...decisions[templateId] };
                        if (e.target.value) stages[stage.id] = e.target.value;
                        else delete stages[stage.id];
                        setDecisions({ ...decisions, [templateId]: stages });
                      }}>
                      <option value="">流程默认（{stage.kind === 'deliver' || stage.gate === 'always' ? '人工拍板' : stage.gate === 'auto' ? '自动处理' : '遇到问题时询问'}）</option>
                      <option value="manual">人工拍板</option>
                      {stage.kind === 'deliver' ? <option value="finish">结束运行，成果留在工作区</option> : <>
                        <option value="on-issue">自动处理，遇到问题时询问</option>
                        <option value="auto">{automaticAction[stage.kind] ?? '按流程规则自动处理'}</option>
                      </>}
                    </select>
                  </label>
                ))}
              </div>
            </fieldset>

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
                {budgetBad && <span className="mt-1 block text-bad">请输入数字，例如 5</span>}
                {unpriced.length > 0 && <span className="mt-1 block text-warn">{unpriced.join('、')} 没有价格，花费统计不到，上限对它不起作用。可以在设置的 API 服务商里填写价格。</span>}
              </label>
              <label className="flex items-start gap-2 text-xs text-mute" title="只支持可以直接打开的静态页面（工作区里有 index.html）">
                <input type="checkbox" aria-label="真实环境验收" className="mt-0.5" checked={pageCheck}
                  onChange={(e) => { setPageCheck(e.target.checked); try { localStorage['gavel.pageCheck'] = e.target.checked ? '1' : '0'; } catch { /* 存不了就只管这一次 */ } }} />
                <span><span className="text-ink">真实环境验收</span>　做的是网页时勾选：每轮改完，在隐藏的浏览器里打开页面，检查控制台报错和手机宽度下的排版，并把截图放到确认卡上。</span>
              </label>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
