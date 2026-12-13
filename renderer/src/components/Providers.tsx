// API 服务商：一个地址加一把密钥，下面可以挂很多个模型。登记之后，这些模型就能在新建运行时选给任何角色。
import { useEffect, useState, type ReactNode } from 'react';
import type { ProviderView } from '../../../src/view.ts';
import { api } from '../api.ts';

const clean = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
type Draft = { original?: string; name: string; baseUrl: string; keyEnv: string; vendor: string; key: string; currency?: 'CNY' };
type Model = ProviderView['models'][number];
const KEY_TEXT = { saved: '密钥已保存', env: '密钥取自环境变量', none: '未设置密钥' };
// 添加时一键填好地址和计价货币。价格不写死在这里，要么向服务商查，要么自己填
const PRESETS: { name: string; baseUrl: string; currency?: 'CNY' }[] = [
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', currency: 'CNY' },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', currency: 'CNY' },
  { name: '阿里云百炼', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', currency: 'CNY' },
  { name: '月之暗面', baseUrl: 'https://api.moonshot.cn/v1', currency: 'CNY' },
  { name: '智谱', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', currency: 'CNY' },
];
const plain = ({ alias: _a, ...m }: Model) => m;

// 引导里用：autoPull 新添加的服务商保存后直接拉一次模型列表；title 换掉自己的标题
export function Providers({ autoPull = false, title, onChange }: { autoPull?: boolean; title?: ReactNode; onChange?: (list: ProviderView[]) => void } = {}) {
  const [list, setList] = useState<ProviderView[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  // 每个 API 服务商各自的临时状态：正在加的模型名、拉回来的模型列表、试调用的结果
  const [adding, setAdding] = useState<Record<string, string>>({});
  // 正在改显示名称的模型：服务商、模型 id、输入框里的字
  const [naming, setNaming] = useState<{ provider: string; id: string; text: string } | null>(null);
  const [fetched, setFetched] = useState<Record<string, string[] | 'busy'>>({});
  const [filter, setFilter] = useState<Record<string, string>>({});
  const [tests, setTests] = useState<Record<string, { ok: boolean; text: string } | 'busy'>>({});

  // 正在填价格的模型：服务商、模型 id、三个输入框
  const [pricing, setPricing] = useState<{ provider: string; id: string; priceIn: string; priceOut: string; priceCached: string } | null>(null);
  const reload = () => api.listProviders().then((l) => { setList(l); onChange?.(l); }, (e) => setError(clean(e)));
  useEffect(() => { reload(); }, []);
  const run = async (fn: () => Promise<unknown>) => { setError(''); try { await fn(); await reload(); } catch (e) { setError(clean(e)); } };

  const saveDraft = () => run(async () => {
    const d = draft!;
    const old = list.find((p) => p.name === d.original);
    await api.saveProvider({ name: d.name, baseUrl: d.baseUrl, keyEnv: d.keyEnv, vendor: d.vendor || undefined, currency: old ? old.currency : d.currency, models: old?.models.map(plain) ?? [] }, d.key || undefined, d.original);
    setDraft(null);
    if (autoPull && !old && d.key.trim()) pull({ name: d.name.trim() } as ProviderView);
  });
  const setModels = (p: ProviderView, ids: string[]) => run(() => api.saveProvider({
    name: p.name, baseUrl: p.baseUrl, keyEnv: p.keyEnv, vendor: p.vendor, currency: p.currency,
    models: ids.map((id) => p.models.find((m) => m.id === id) ?? { id }).map(({ id, name, priceIn, priceOut, priceCached, priceManual }: any) => ({ id, name, priceIn, priceOut, priceCached, priceManual })),
  }));
  // 给模型起一个显示名称；留空或和原名一样就是不起
  const renameModel = (p: ProviderView, id: string, name: string) => run(() => api.saveProvider({
    name: p.name, baseUrl: p.baseUrl, keyEnv: p.keyEnv, vendor: p.vendor, currency: p.currency,
    models: p.models.map(plain).map((m) => (m.id === id ? { ...m, name: name.trim() || undefined } : m)),
  }));
  // 自己填价格：三个都空就是清掉
  const savePrice = () => {
    const q = pricing!;
    const p = list.find((x) => x.name === q.provider)!;
    const num = (v: string) => (v.trim() === '' ? undefined : Number(v));
    const priceIn = num(q.priceIn), priceOut = num(q.priceOut), priceCached = num(q.priceCached);
    if ([priceIn, priceOut, priceCached].some((v) => v !== undefined && !(v >= 0))) return setError('价格要填不小于 0 的数字');
    if (priceIn === undefined && (priceOut !== undefined || priceCached !== undefined)) return setError('至少要填输入价格');
    setPricing(null);
    run(() => api.saveProvider({
      name: p.name, baseUrl: p.baseUrl, keyEnv: p.keyEnv, vendor: p.vendor, currency: p.currency,
      models: p.models.map(plain).map((m) => {
        if (m.id !== q.id) return m;
        const { priceIn: _i, priceOut: _o, priceCached: _c, priceManual: _m, ...rest } = m;
        return priceIn === undefined ? rest : { ...rest, priceIn, priceOut: priceOut ?? priceIn, ...(priceCached !== undefined ? { priceCached } : {}), priceManual: true };
      }),
    }));
  };
  // 这个服务商的价格是按美元还是人民币标的
  const toggleCurrency = (p: ProviderView) => run(() => api.saveProvider({
    name: p.name, baseUrl: p.baseUrl, keyEnv: p.keyEnv, vendor: p.vendor, currency: p.currency === 'CNY' ? undefined : 'CNY',
    models: p.models.map(plain),
  }));
  // 向服务商查一次价格
  const [priceNote, setPriceNote] = useState<Record<string, string>>({});
  const syncPrices = async (p: ProviderView) => {
    setError('');
    try {
      const r = await api.syncPrices(p.name);
      setPriceNote((n) => ({ ...n, [p.name]: r ? `已从${r.source}取得 ${r.count} 个模型的价格（${r.currency === 'CNY' ? '人民币' : '美元'}计价）` : '这个服务商没有提供可查询的价格。点模型旁的「价格」手动填写，否则它的花费统计不到' }));
      await reload();
    } catch (e) { setError(clean(e)); }
  };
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
        {title ?? <><b className="font-semibold">API 服务商</b><span className="text-xs text-mute">通过 API 密钥调用的模型。一个服务商填一次地址和密钥，可添加多个模型</span></>}
        <span className="flex-1" />
        {!draft && <button className={`${btn} border border-accent-dim hover:bg-panel2`} onClick={() => { setError(''); setMore(false); setDraft({ name: '', baseUrl: '', keyEnv: '', vendor: '', key: '' }); }}>添加</button>}
      </div>

      {draft && (
        <div className="mb-3 space-y-3 rounded-xl border border-accent-dim p-4">
          {!draft.original && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-mute">
              常用：
              {PRESETS.map((x) => (
                <button key={x.name} className={`rounded-md border px-2 py-0.5 hover:border-ink ${draft.baseUrl === x.baseUrl ? 'border-ink text-ink' : 'border-line'}`}
                  onClick={() => setDraft({ ...draft, name: draft.name && !PRESETS.some((y) => y.name === draft.name) ? draft.name : x.name, baseUrl: x.baseUrl, currency: x.currency })}>{x.name}</button>
              ))}
              <span>其他兼容 OpenAI 格式的服务商直接填地址</span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            {input('名称', 'name', '比如 OpenRouter、公司网关', { hint: '仅用于显示' })}
            {input('密钥', 'key', draft.original ? '留空则不修改' : 'sk-…', { password: true, hint: '使用系统加密保存，不会以明文写入文件' })}
          </div>
          {input('接口地址', 'baseUrl', 'https://openrouter.ai/api/v1', { mono: true, hint: '兼容 OpenAI 格式的地址，填到 /v1 这一层' })}
          <button className="text-xs text-mute hover:text-ink" onClick={() => setMore(!more)}>{more ? '收起' : '更多选项（厂商、环境变量）'}</button>
          {more && (
            <div className="grid grid-cols-2 gap-3">
              {input('厂商', 'vendor', '留空则使用名称', { hint: '流程要求「不同厂商」时按这个比较' })}
              {input('环境变量名', 'keyEnv', '自动生成', { mono: true, hint: '如不在此填写密钥，将从该环境变量读取' })}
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
                <button className={`${btn} text-mute hover:text-bad`} onClick={() => { if (confirm(`删除 API 服务商「${p.name}」及其下的 ${p.models.length} 个模型？已选用这些模型的角色需要重新选择。`)) run(() => api.removeProvider(p.name)); }}>删除</button>
                <button className={`${btn} text-mute hover:text-ink`} title="向服务商查询各模型的价格，用来统计花费" disabled={p.key === 'none'} onClick={() => syncPrices(p)}>同步价格</button>
                <button className={`${btn} text-mute hover:text-ink`} title="这个服务商的价格按什么货币标价。人民币会按汇率折成美元计入花费" onClick={() => toggleCurrency(p)}>计价：{p.currency === 'CNY' ? '人民币' : '美元'}</button>
                <button className={`${btn} border border-accent-dim hover:bg-panel2`} disabled={got === 'busy' || p.key === 'none'} onClick={() => pull(p)}>{got === 'busy' ? '拉取中…' : '拉取模型'}</button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 px-3.5 pb-3">
                {p.models.map((m) => {
                  const t = tests[m.alias];
                  return (
                    <span key={m.id} data-model={m.alias} className="inline-flex items-center gap-1.5 rounded-md bg-panel2 py-0.5 pl-2 pr-1 font-mono text-xs" title={[m.alias !== m.id ? `选模型时显示为 ${m.alias}，实际调用 ${m.id}` : '', m.priceIn !== undefined ? `每百万 token：输入 ${p.currency === 'CNY' ? '¥' : '$'}${m.priceIn}，输出 ${p.currency === 'CNY' ? '¥' : '$'}${m.priceOut ?? '?'}${m.priceCached !== undefined ? `，缓存命中 ${p.currency === 'CNY' ? '¥' : '$'}${m.priceCached}` : ''}` : '没有价格，这个模型的花费统计不到'].filter(Boolean).join('\n')}>
                      {naming?.provider === p.name && naming.id === m.id ? (
                        <input autoFocus aria-label="显示名称" className="w-32 rounded border border-accent-dim bg-bg px-1 outline-none" placeholder={m.id} value={naming.text}
                          onChange={(e) => setNaming({ ...naming, text: e.target.value })}
                          onBlur={() => setNaming(null)}
                          onKeyDown={(e) => { if (e.key === 'Enter') { renameModel(p, m.id, naming.text); setNaming(null); } if (e.key === 'Escape') setNaming(null); }} />
                      ) : (
                        <button className="hover:underline" title="点击设置显示名称" onClick={() => setNaming({ provider: p.name, id: m.id, text: m.name ?? '' })}>
                          {m.name ? <>{m.name}<span className="ml-1 text-mute">{m.id}</span></> : m.id}
                        </button>
                      )}
                      <button className={`font-sans hover:text-ink ${m.priceIn === undefined ? 'text-warn' : 'text-mute'}`} title={m.priceIn === undefined ? '没有价格，花费统计不到。点击填写' : '修改价格'}
                        onClick={() => { setError(''); setPricing({ provider: p.name, id: m.id, priceIn: m.priceIn?.toString() ?? '', priceOut: m.priceOut?.toString() ?? '', priceCached: m.priceCached?.toString() ?? '' }); }}>
                        {m.priceIn === undefined ? '价格未知' : '价格'}
                      </button>
                      <button className="font-sans text-mute hover:text-ink" disabled={t === 'busy' || p.key === 'none'} onClick={() => test(m.alias)}>{t === 'busy' ? '…' : '测试'}</button>
                      <button className="px-0.5 font-sans text-mute hover:text-bad" title="移除模型" onClick={() => setModels(p, p.models.filter((x) => x.id !== m.id).map((x) => x.id))}>×</button>
                    </span>
                  );
                })}
                <input aria-label="添加模型" className="w-36 rounded-md border border-dashed border-accent-dim bg-transparent px-2 py-0.5 font-mono text-xs outline-none placeholder:font-sans placeholder:text-mute focus:border-ink"
                  placeholder="＋ 添加模型，回车确认" value={adding[p.name] ?? ''} onChange={(e) => setAdding({ ...adding, [p.name]: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') { addModel(p, adding[p.name] ?? ''); setAdding({ ...adding, [p.name]: '' }); } }} />
              </div>
              {p.models.map((m) => tests[m.alias]).some((t) => t && t !== 'busy') && (
                <div className="space-y-0.5 border-t border-line px-3.5 py-2">
                  {p.models.map((m) => { const t = tests[m.alias]; return t && t !== 'busy' ? <div key={m.id} className={`break-words font-mono text-xs ${t.ok ? 'text-mute' : 'text-bad'}`}>{m.id}：{t.ok ? `回复「${t.text}」` : t.text}</div> : null; })}
                </div>
              )}

              {pricing?.provider === p.name && (() => {
                const unit = p.currency === 'CNY' ? '¥' : '$';
                const box = (label: string, key: 'priceIn' | 'priceOut' | 'priceCached', placeholder: string) => (
                  <label className="flex items-center gap-1">
                    {label}
                    <input aria-label={label} inputMode="decimal" className="w-20 rounded-md border border-line bg-bg px-2 py-0.5 font-mono outline-none focus:border-accent-dim" placeholder={placeholder}
                      value={pricing[key]} onChange={(e) => setPricing({ ...pricing, [key]: e.target.value })}
                      onKeyDown={(e) => { if (e.key === 'Enter') savePrice(); if (e.key === 'Escape') setPricing(null); }} />
                  </label>
                );
                return (
                  <div className="border-t border-line px-3.5 py-2.5 text-xs text-mute">
                    <div className="mb-2"><span className="font-mono text-ink">{pricing.id}</span> 每百万 token 的价格（{unit}，按「计价」的货币填；三项都清空表示不设价格）</div>
                    <div className="flex flex-wrap items-center gap-3">
                      {box('输入', 'priceIn', '必填')}
                      {box('输出', 'priceOut', '同输入')}
                      {box('缓存命中', 'priceCached', '同输入')}
                      <button className={`${btn} bg-accent text-bg hover:opacity-85`} onClick={savePrice}>保存</button>
                      <button className={`${btn} text-mute hover:text-ink`} onClick={() => setPricing(null)}>取消</button>
                    </div>
                    <div className="mt-1.5">价格在服务商的定价页能查到。自己填的价格「同步价格」时不会被覆盖。</div>
                  </div>
                );
              })()}
              {priceNote[p.name] &&<div className="border-t border-line px-3.5 py-2 text-xs text-mute">{priceNote[p.name]}</div>}
              {Array.isArray(got) && (
                <div className="border-t border-line bg-panel2 px-3.5 py-2.5">
                  <div className="mb-2 flex items-center gap-2 text-xs text-mute">
                    <span>接口提供 {got.length} 个模型，点击添加</span>
                    <input aria-label="筛选模型" className="w-40 rounded-md border border-line bg-bg px-2 py-0.5 outline-none" placeholder="筛选…" value={filter[p.name] ?? ''} onChange={(e) => setFilter({ ...filter, [p.name]: e.target.value })} />
                    <span className="flex-1" />
                    <button className="hover:text-ink" onClick={() => setFetched(({ [p.name]: _x, ...f }) => f)}>收起</button>
                  </div>
                  <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                    {options.slice(0, 200).map((id) => <button key={id} className="rounded-md border border-line bg-bg px-2 py-0.5 font-mono text-xs hover:border-ink" onClick={() => addModel(p, id)}>{id}</button>)}
                    {!options.length && <span className="text-xs text-mute">没有可添加的模型</span>}
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {!list.length && !draft && <p className="text-[13px] text-mute">尚未添加 API 服务商。添加后可使用订阅命令行之外的模型。</p>}
      </div>
      <p className="mt-3 text-xs text-mute">这里的模型通过接口调用，读写文件和执行命令由 Gavel 代为完成；执行命令时优先在沙箱中运行，没有沙箱时逐条请你确认。</p>
    </div>
  );
}
