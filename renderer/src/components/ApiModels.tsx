// 自定义模型：登记走接口的模型（兼容 OpenAI 格式），之后就能在新建运行时选给某个角色。
import { useEffect, useState } from 'react';
import type { ApiModelView } from '../../../src/view.ts';
import { api } from '../api.ts';

const clean = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
type Draft = { name: string; baseUrl: string; model: string; keyEnv: string; vendor: string; priceIn: string; priceOut: string; key: string; isNew: boolean };
const EMPTY: Draft = { name: '', baseUrl: '', model: '', keyEnv: '', vendor: '', priceIn: '', priceOut: '', key: '', isNew: true };
const KEY_TEXT = { saved: '密钥已保存', env: '密钥来自环境变量', none: '还没有密钥' };

export function ApiModels() {
  const [list, setList] = useState<ApiModelView[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [tests, setTests] = useState<Record<string, { ok: boolean; text: string } | 'busy'>>({});

  const reload = () => api.listApiModels().then(setList, (e) => setError(clean(e)));
  useEffect(() => { reload(); }, []);

  const edit = (m: ApiModelView) => {
    setError('');
    setMore(!!(m.vendor || m.priceIn !== undefined || m.priceOut !== undefined || m.key === 'env'));
    setDraft({ name: m.name, baseUrl: m.baseUrl, model: m.model, keyEnv: m.keyEnv, vendor: m.vendor ?? '', priceIn: m.priceIn?.toString() ?? '', priceOut: m.priceOut?.toString() ?? '', key: '', isNew: false });
  };
  const save = async () => {
    if (!draft) return;
    setError('');
    try {
      const num = (v: string) => (v.trim() === '' ? undefined : Number(v));
      await api.saveApiModel({ name: draft.name.trim(), baseUrl: draft.baseUrl, model: draft.model, keyEnv: draft.keyEnv, vendor: draft.vendor || undefined, priceIn: num(draft.priceIn), priceOut: num(draft.priceOut) }, draft.key || undefined);
      setDraft(null);
      await reload();
    } catch (e) { setError(clean(e)); }
  };
  const remove = async (m: ApiModelView) => {
    if (!confirm(`删除模型「${m.name}」？已经选了它的角色要重新选。`)) return;
    await api.removeApiModel(m.name).catch((e) => setError(clean(e)));
    await reload();
  };
  const test = async (m: ApiModelView) => {
    setTests((t) => ({ ...t, [m.name]: 'busy' }));
    const r = await api.testApiModel(m.name).then((text) => ({ ok: true, text }), (e) => ({ ok: false, text: clean(e) }));
    setTests((t) => ({ ...t, [m.name]: r }));
  };

  const field = 'w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent-dim';
  const btn = 'shrink-0 rounded-md px-3 py-1.5 text-sm transition disabled:opacity-40';
  const input = (label: string, key: keyof Draft, placeholder: string, opts: { mono?: boolean; password?: boolean; disabled?: boolean; hint?: string } = {}) => (
    <label className="block text-sm text-mute">
      {label}
      <input aria-label={label} type={opts.password ? 'password' : 'text'} disabled={opts.disabled} placeholder={placeholder}
        className={`mt-1 text-ink ${field} ${opts.mono ? 'font-mono' : ''} disabled:opacity-60`} value={draft![key] as string}
        onChange={(e) => setDraft({ ...draft!, [key]: e.target.value })} />
      {opts.hint && <span className="mt-1 block text-xs">{opts.hint}</span>}
    </label>
  );

  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-base font-semibold">自定义模型</h2>
        <p className="mt-1 text-sm text-mute">
          除了 claude 和 codex 两个命令行，还可以登记走接口的模型（兼容 OpenAI 格式的都行，比如 DeepSeek、各家聚合接口）。登记之后，新建运行时就能把它选给某个角色。
          这类模型自己只会一问一答，读文件、改文件、跑命令都由 Gavel 替它做，所以任何角色都能当。跑命令时有沙箱就在沙箱里跑（只能写工作目录、不能联网），没有沙箱就每条先问你。
        </p>
      </div>

      {list.map((m) => {
        const t = tests[m.name];
        return (
          <div key={m.name} data-api-model={m.name} className="rounded-md border border-line bg-panel p-3 text-sm">
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="font-medium">{m.name} <span className="ml-1 font-mono text-xs text-mute">{m.model}</span></div>
                <div className="truncate font-mono text-xs text-mute">{m.baseUrl}</div>
              </div>
              <span className={`shrink-0 text-xs ${m.key === 'none' ? 'text-warn' : 'text-mute'}`}>{KEY_TEXT[m.key]}</span>
              <button className={`${btn} border border-line hover:border-accent-dim`} disabled={t === 'busy' || m.key === 'none'} onClick={() => test(m)}>{t === 'busy' ? '调用中…' : '试一下'}</button>
              <button className={`${btn} border border-line hover:border-accent-dim`} onClick={() => edit(m)}>修改</button>
              <button className={`${btn} text-mute hover:text-bad`} onClick={() => remove(m)}>删除</button>
            </div>
            {t && t !== 'busy' && <div className={`mt-2 break-words font-mono text-xs ${t.ok ? 'text-accent' : 'text-bad'}`}>{t.ok ? `回复：${t.text}` : t.text}</div>}
          </div>
        );
      })}

      {draft ? (
        <div className="space-y-3 rounded-md border border-accent-dim/60 bg-panel p-4">
          <div className="grid grid-cols-2 gap-3">
            {input('名字', 'name', 'deepseek', { mono: true, disabled: !draft.isNew, hint: '选模型时看到的名字' })}
            {input('模型名', 'model', 'deepseek-chat', { mono: true, hint: '发给接口的模型名，照服务商文档填' })}
          </div>
          {input('接口地址', 'baseUrl', 'https://api.deepseek.com/v1', { mono: true, hint: '填到 /v1 这一层，后面会自动接上 /chat/completions' })}
          {input('密钥', 'key', draft.isNew ? 'sk-…' : '留空就不改', { password: true, hint: '用系统自带的加密保存（macOS 是钥匙串，Windows 是账户凭据保护），不会以明文写进任何文件，也不会再显示出来' })}
          <button className="text-xs text-mute hover:text-ink" onClick={() => setMore(!more)}>{more ? '收起' : '更多选项（价格、厂商、改用环境变量）'}</button>
          {more && (
            <div className="grid grid-cols-2 gap-3">
              {input('输入价格（美元 / 百万 token）', 'priceIn', '不填就不统计花费')}
              {input('输出价格（美元 / 百万 token）', 'priceOut', '不填就不统计花费')}
              {input('厂商', 'vendor', '不填就用名字', { hint: '流程要求「不同厂商」时按这个比较' })}
              {input('环境变量名', 'keyEnv', '自动生成', { mono: true, hint: '不想在这里填密钥，就把密钥放进这个环境变量' })}
            </div>
          )}
          {error && <p className="text-sm text-bad">{error}</p>}
          <div className="flex gap-2">
            <button className={`${btn} bg-accent font-medium text-bg`} disabled={!draft.name.trim() || !draft.baseUrl.trim() || !draft.model.trim()} onClick={save}>保存模型</button>
            <button className={`${btn} text-mute hover:text-ink`} onClick={() => { setDraft(null); setError(''); }}>取消</button>
          </div>
        </div>
      ) : (
        <>
          {error && <p className="text-sm text-bad">{error}</p>}
          <button className={`${btn} border border-line hover:border-accent-dim`} onClick={() => { setError(''); setMore(false); setDraft(EMPTY); }}>＋ 添加模型</button>
        </>
      )}
    </div>
  );
}
