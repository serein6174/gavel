// 接入点：一个地址加一把密钥，下面可以挂很多个模型。登记之后，这些模型就能在新建运行时选给任何角色。
import { useEffect, useState } from 'react';
import type { ProviderView } from '../../../src/view.ts';
import { api } from '../api.ts';

const clean = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
type Draft = { original?: string; name: string; baseUrl: string; keyEnv: string; vendor: string; key: string };
const KEY_TEXT = { saved: '密钥已保存', env: '密钥取自环境变量', none: '还没有密钥' };

export function Providers() {
  const [list, setList] = useState<ProviderView[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  // 每个接入点各自的临时状态：正在加的模型名、拉回来的模型列表、试调用的结果
  const [adding, setAdding] = useState<Record<string, string>>({});
  const [fetched, setFetched] = useState<Record<string, string[] | 'busy'>>({});
  const [filter, setFilter] = useState<Record<string, string>>({});
  const [tests, setTests] = useState<Record<string, { ok: boolean; text: string } | 'busy'>>({});

  const reload = () => api.listProviders().then(setList, (e) => setError(clean(e)));
  useEffect(() => { reload(); }, []);
  const run = async (fn: () => Promise<unknown>) => { setError(''); try { await fn(); await reload(); } catch (e) { setError(clean(e)); } };

  const saveDraft = () => run(async () => {
    const d = draft!;
    const old = list.find((p) => p.name === d.original);
    await api.saveProvider({ name: d.name, baseUrl: d.baseUrl, keyEnv: d.keyEnv, vendor: d.vendor || undefined, models: old?.models.map(({ alias: _a, ...m }) => m) ?? [] }, d.key || undefined, d.original);
    setDraft(null);
  });
  const setModels = (p: ProviderView, ids: string[]) => run(() => api.saveProvider({
    name: p.name, baseUrl: p.baseUrl, keyEnv: p.keyEnv, vendor: p.vendor,
    models: ids.map((id) => p.models.find((m) => m.id === id) ?? { id }).map(({ id, priceIn, priceOut }: any) => ({ id, priceIn, priceOut })),
  }));
  const addModel = (p: ProviderView, id: string) => { if (id.trim() && !p.models.some((m) => m.id === id.trim())) setModels(p, [...p.models.map((m) => m.id), id.trim()]); };
  const pull = async (p: ProviderView) => {
    setError('');
    setFetched((f) => ({ ...f, [p.name]: 'busy' }));
    try { const ids = await api.fetchProviderModels(p.name); setFetched((f) => ({ ...f, [p.name]: ids })); } catch (e) { setError(clean(e)); setFetched(({ [p.name]: _x, ...f }) => f); }
  };
  const test = async (alias: string) => {
    setTests((t) => ({ ...t, [alias]: 'busy' }));
    const r = await api.testApiModel(alias).then((text) => ({ ok: true, text }), (e) => ({ ok: false, text: clean(e) }));
    setTests((t) => ({ ...t, [alias]: r }));
  };

  const field = 'w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-[13px] outline-none focus:border-accent-dim';
  const btn = 'shrink-0 rounded-lg px-3 py-1 text-[13px] transition disabled:opacity-40';
  const input = (label: string, key: keyof Draft, placeholder: string, opts: { mono?: boolean; password?: boolean; hint?: string } = {}) => (
    <label className="block text-xs text-mute">
      {label}
      <input aria-label={label} type={opts.password ? 'password' : 'text'} placeholder={placeholder} className={`mt-1 text-ink ${field} ${opts.mono ? 'font-mono' : ''}`}
        value={draft![key] as string} onChange={(e) => setDraft({ ...draft!, [key]: e.target.value })} />
      {opts.hint && <span className="mt-1 block">{opts.hint}</span>}
    </label>
  );

  return (
    <div>
      <div className="mb-2 flex items-center gap-2.5">
        <b className="font-semibold">接入点</b><span className="text-xs text-mute">一个地址、一把密钥，可以带很多个模型</span>
        <span className="flex-1" />
        {!draft && <button className={`${btn} border border-accent-dim hover:bg-panel2`} onClick={() => { setError(''); setMore(false); setDraft({ name: '', baseUrl: '', keyEnv: '', vendor: '', key: '' }); }}>添加</button>}
      </div>

      {draft && (
        <div className="mb-3 space-y-3 rounded-xl border border-accent-dim p-4">
          <div className="grid grid-cols-2 gap-3">
            {input('名字', 'name', '比如 OpenRouter、公司网关', { hint: '自己认得出就行' })}
            {input('密钥', 'key', draft.original ? '留空就不改' : 'sk-…', { password: true, hint: '用系统自带的加密保存，不会以明文写进任何文件' })}
          </div>
          {input('接口地址', 'baseUrl', 'https://openrouter.ai/api/v1', { mono: true, hint: '兼容 OpenAI 格式的地址，填到 /v1 这一层' })}
          <button className="text-xs text-mute hover:text-ink" onClick={() => setMore(!more)}>{more ? '收起' : '更多选项（厂商、改用环境变量）'}</button>
          {more && (
            <div className="grid grid-cols-2 gap-3">
              {input('厂商', 'vendor', '不填就用名字', { hint: '流程要求「不同厂商」时按这个比较' })}
              {input('环境变量名', 'keyEnv', '自动生成', { mono: true, hint: '不想在这里填密钥，就把密钥放进这个环境变量' })}
            </div>
          )}
          <div className="flex gap-2">
            <button className={`${btn} bg-accent text-bg hover:opacity-85`} disabled={!draft.name.trim() || !draft.baseUrl.trim()} onClick={saveDraft}>保存</button>
            <button className={`${btn} text-mute hover:text-ink`} onClick={() => { setDraft(null); setError(''); }}>取消</button>
          </div>
        </div>
      )}
      {error && <p className="mb-2 text-[13px] text-bad">{error}</p>}

      <div className="space-y-2.5">
        {list.map((p) => {
          const got = fetched[p.name];
          const options = Array.isArray(got) ? got.filter((id) => !p.models.some((m) => m.id === id) && id.toLowerCase().includes((filter[p.name] ?? '').toLowerCase())) : [];
          return (
            <div key={p.name} data-provider={p.name} className="overflow-hidden rounded-xl border border-line">
              <div className="flex items-center gap-3 px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <div>{p.name}</div>
                  <div className="truncate font-mono text-xs text-mute">{p.baseUrl} · <span className={p.key === 'none' ? 'text-warn' : ''}>{KEY_TEXT[p.key]}{p.key === 'env' ? ` ${p.keyEnv}` : ''}</span></div>
                </div>
                <button className={`${btn} text-mute hover:text-ink`} onClick={() => { setError(''); setMore(!!p.vendor || p.key === 'env'); setDraft({ original: p.name, name: p.name, baseUrl: p.baseUrl, keyEnv: p.keyEnv, vendor: p.vendor ?? '', key: '' }); }}>修改</button>
                <button className={`${btn} text-mute hover:text-bad`} onClick={() => { if (confirm(`删除接入点「${p.name}」和它下面的 ${p.models.length} 个模型？已经选了它们的角色要重新选。`)) run(() => api.removeProvider(p.name)); }}>删除</button>
                <button className={`${btn} border border-accent-dim hover:bg-panel2`} disabled={got === 'busy' || p.key === 'none'} onClick={() => pull(p)}>{got === 'busy' ? '拉取中…' : '拉取模型'}</button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 px-3.5 pb-3">
                {p.models.map((m) => {
                  const t = tests[m.alias];
                  return (
                    <span key={m.id} data-model={m.alias} className="inline-flex items-center gap-1.5 rounded-md bg-panel2 py-0.5 pl-2 pr-1 font-mono text-xs" title={m.alias !== m.id ? `选模型时显示为 ${m.alias}` : undefined}>
                      {m.id}
                      <button className="font-sans text-mute hover:text-ink" disabled={t === 'busy' || p.key === 'none'} onClick={() => test(m.alias)}>{t === 'busy' ? '…' : '试'}</button>
                      <button className="px-0.5 font-sans text-mute hover:text-bad" title="去掉这个模型" onClick={() => setModels(p, p.models.filter((x) => x.id !== m.id).map((x) => x.id))}>×</button>
                    </span>
                  );
                })}
                <input aria-label="加模型" className="w-36 rounded-md border border-dashed border-accent-dim bg-transparent px-2 py-0.5 font-mono text-xs outline-none placeholder:font-sans placeholder:text-mute focus:border-ink"
                  placeholder="＋ 加模型，回车" value={adding[p.name] ?? ''} onChange={(e) => setAdding({ ...adding, [p.name]: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') { addModel(p, adding[p.name] ?? ''); setAdding({ ...adding, [p.name]: '' }); } }} />
              </div>
              {p.models.map((m) => tests[m.alias]).some((t) => t && t !== 'busy') && (
                <div className="space-y-0.5 border-t border-line px-3.5 py-2">
                  {p.models.map((m) => { const t = tests[m.alias]; return t && t !== 'busy' ? <div key={m.id} className={`break-words font-mono text-xs ${t.ok ? 'text-mute' : 'text-bad'}`}>{m.id}：{t.ok ? `回复「${t.text}」` : t.text}</div> : null; })}
                </div>
              )}

              {Array.isArray(got) && (
                <div className="border-t border-line bg-panel2 px-3.5 py-2.5">
                  <div className="mb-2 flex items-center gap-2 text-xs text-mute">
                    <span>接口里有 {got.length} 个模型，点一下加进来</span>
                    <input aria-label="筛选模型" className="w-40 rounded-md border border-line bg-bg px-2 py-0.5 outline-none" placeholder="筛选…" value={filter[p.name] ?? ''} onChange={(e) => setFilter({ ...filter, [p.name]: e.target.value })} />
                    <span className="flex-1" />
                    <button className="hover:text-ink" onClick={() => setFetched(({ [p.name]: _x, ...f }) => f)}>收起</button>
                  </div>
                  <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                    {options.slice(0, 200).map((id) => <button key={id} className="rounded-md border border-line bg-bg px-2 py-0.5 font-mono text-xs hover:border-ink" onClick={() => addModel(p, id)}>{id}</button>)}
                    {!options.length && <span className="text-xs text-mute">没有可加的了</span>}
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {!list.length && !draft && <p className="text-[13px] text-mute">还没有接入点。添加一个，就能用上 claude、codex 之外的模型。</p>}
      </div>
      <p className="mt-3 text-xs text-mute">接入点里的模型只会一问一答，读文件、改文件、跑命令由 Gavel 替它做；跑命令时有沙箱就在沙箱里跑，没有就每条先问你。</p>
    </div>
  );
}
