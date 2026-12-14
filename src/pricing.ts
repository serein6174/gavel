import { apiFetch, assertApiUrl } from './api-credentials.ts';
// 向服务商自己查模型的价格，不用人去填。
// 认得两类：模型列表里直接带价格的（OpenRouter 这一类），和 new-api / one-api 一类网关公开的价目接口。
// 都查不到就返回 null，价格留给用户自己填。
export interface Price { priceIn: number; priceOut: number; priceCached?: number }
export interface PriceList { source: string; currency?: 'CNY'; prices: Record<string, Price> }

const getJson = async (url: string, headers: Record<string, string> = {}): Promise<any> => {
  const res = await apiFetch(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
};
const num = (x: unknown) => (x === undefined || x === null || x === '' || !Number.isFinite(Number(x)) ? undefined : Number(x));

// 模型列表里每个模型带 pricing：每个 token 多少美元
async function fromModelList(baseUrl: string, key?: string): Promise<PriceList | null> {
  const data = await getJson(`${baseUrl}/models`, key ? { authorization: `Bearer ${key}` } : {});
  const prices: Record<string, Price> = {};
  for (const m of data?.data ?? []) {
    const p = m?.pricing;
    const i = num(p?.prompt);
    const o = num(p?.completion);
    if (typeof m?.id !== 'string' || i === undefined || o === undefined || i < 0 || o < 0) continue;
    const cached = num(p.input_cache_read);
    prices[m.id] = { priceIn: i * 1e6, priceOut: o * 1e6, ...(cached !== undefined && cached >= 0 ? { priceCached: cached * 1e6 } : {}) };
  }
  return Object.keys(prices).length ? { source: '模型列表', prices } : null;
}

// new-api 一类的网关：/api/pricing 给的是倍率，1 倍 = 每百万输入 2 个计价单位；
// 计价单位是美元还是人民币、要不要再乘汇率，看 /api/status
async function fromGateway(baseUrl: string): Promise<PriceList | null> {
  const origin = new URL(baseUrl).origin;
  const data = await getJson(`${origin}/api/pricing`);
  const status = (await getJson(`${origin}/api/status`).catch(() => null))?.data ?? {};
  const cny = status.quota_display_type === 'CNY';
  const rate = cny ? (num(status.usd_exchange_rate) ?? 1) : 1;
  const prices: Record<string, Price> = {};
  for (const m of data?.data ?? []) {
    const ratio = num(m?.model_ratio);
    // 按次计费的模型（quota_type 1）没有每百万 token 的价格
    if (typeof m?.model_name !== 'string' || ratio === undefined || m.quota_type === 1) continue;
    const priceIn = ratio * 2 * rate;
    const cache = num(m.cache_ratio);
    prices[m.model_name] = { priceIn, priceOut: priceIn * (num(m.completion_ratio) ?? 1), ...(cache !== undefined ? { priceCached: priceIn * cache } : {}) };
  }
  return Object.keys(prices).length ? { source: '服务商的价目接口', ...(cny ? { currency: 'CNY' as const } : {}), prices } : null;
}

export async function fetchPrices(baseUrl: string, key?: string): Promise<PriceList | null> {
  assertApiUrl(baseUrl);
  const base = baseUrl.replace(/\/+$/, '');
  const got = (await fromModelList(base, key).catch(() => null)) ?? (await fromGateway(base).catch(() => null));
  if (!got) return null;
  // 换算出来的小数去掉浮点尾巴
  const tidy = (x: number) => Math.round(x * 1e6) / 1e6;
  for (const p of Object.values(got.prices)) { p.priceIn = tidy(p.priceIn); p.priceOut = tidy(p.priceOut); if (p.priceCached !== undefined) p.priceCached = tidy(p.priceCached); }
  return got;
}
