// 可用的模型：三个命令行代理是内置的，走接口的模型在设置里登记。角色绑定时按名字找。
export interface ApiModel {
  // 绑定角色时用的名字
  name: string;
  // 兼容 OpenAI 格式的接口地址，如 https://api.deepseek.com/v1
  baseUrl: string;
  // 发给接口的模型名
  model: string;
  // 存放密钥的环境变量名。密钥明文不进设置文件
  keyEnv: string;
  // 在桌面版里填的密钥：用系统钥匙串加密后的密文。只有桌面版能解开；命令行要用的话，自己设 keyEnv 那个环境变量
  keyEnc?: string;
  // 属于哪家厂商，用来检查「要用不同厂商」的约束；不写就用 name
  vendor?: string;
  // 每百万 token 的美元价格，写了才能统计花费
  priceIn?: number;
  priceOut?: number;
  // 命中缓存的输入按这个价算；不写就和普通输入一个价
  priceCached?: number;
}

export interface ModelInfo {
  name: string;
  vendor: string;
  // true：命令行代理，读写仓库、跑命令都是它自己来。false：走接口的模型，这些由 Gavel 替它做
  tools: boolean;
  // 命令行代理：用哪个命令行，以及让它用哪个模型（不写就是它自己的默认模型）
  cli?: CliName;
  model?: string;
  api?: ApiModel;
}

export const CLI_NAMES = ['claude', 'codex', 'gemini'] as const;
export type CliName = (typeof CLI_NAMES)[number];
// 每个命令行代理下面额外可选的模型：选模型时叫「命令行/模型」，比如 claude/opus
export type CliModels = Partial<Record<CliName, string[]>>;
// claude、gemini 命令行没有列出模型的命令，这里放官方文档里写明的名字（codex 的从它自己的接口读）。
// 列表之外的模型可以在设置里手动添加
export const CLI_CATALOG: Partial<Record<CliName, { id: string; note?: string }[]>> = {
  claude: [
    { id: 'opus', note: '最新 Opus' }, { id: 'sonnet', note: '最新 Sonnet' }, { id: 'haiku', note: '最新 Haiku' }, { id: 'fable', note: '最新 Fable' },
    { id: 'opusplan', note: '规划用 Opus，执行用 Sonnet' }, { id: 'opus[1m]', note: '百万上下文' }, { id: 'sonnet[1m]', note: '百万上下文' },
  ],
  gemini: [
    { id: 'gemini-3-pro-preview' }, { id: 'gemini-3-flash-preview' }, { id: 'gemini-2.5-pro' }, { id: 'gemini-2.5-flash' },
  ],
};
export const isCliModelId = (id: unknown): id is string => typeof id === 'string' && /^[\w.:\-\[\]]{1,80}$/.test(id);

const BUILTIN: ModelInfo[] = [
  { name: 'claude', vendor: 'anthropic', tools: true, cli: 'claude' },
  { name: 'codex', vendor: 'openai', tools: true, cli: 'codex' },
  { name: 'gemini', vendor: 'google', tools: true, cli: 'gemini' },
];

// 整理设置里填的模型名：去空、去重，只留写法正常的
export function cleanCliModels(raw: unknown): CliModels {
  const out: CliModels = {};
  for (const cli of CLI_NAMES) {
    const list = (raw as any)?.[cli];
    if (!Array.isArray(list)) continue;
    const ids = [...new Set(list.map((x) => String(x).trim()).filter(isCliModelId))].slice(0, 20);
    if (ids.length) out[cli] = ids;
  }
  return out;
}

const models = new Map<string, ModelInfo>(BUILTIN.map((m) => [m.name, m]));

// API 服务商：一个地址加一把密钥，下面可以挂很多个模型（聚合接口、公司网关都是这样）
export interface ApiProvider {
  // 给人看的名字
  name: string;
  baseUrl: string;
  keyEnv: string;
  keyEnc?: string;
  vendor?: string;
  // 下面这些价格是用什么货币写的；不写就是美元。国内平台多数按人民币标价
  currency?: 'CNY';
  // id：发给接口的模型名；name：自己起的名字，选模型时显示它（不写就用 id）
  models: { id: string; name?: string; priceIn?: number; priceOut?: number; priceCached?: number; priceManual?: boolean }[];
}

// API 服务商下面的模型在选模型时叫什么：一般就是模型名；和别处重名时前面加上 API 服务商的名字
export function providerAliases(providers: ApiProvider[], taken: Iterable<string> = BUILTIN.map((b) => b.name)): Map<ApiProvider, string[]> {
  const count = new Map<string, number>();
  for (const t of taken) count.set(t, 1);
  const shown = (m: { id: string; name?: string }) => m.name || m.id;
  for (const p of providers) for (const m of p.models) count.set(shown(m), (count.get(shown(m)) ?? 0) + 1);
  return new Map(providers.map((p) => [p, p.models.map((m) => ((count.get(shown(m)) ?? 0) > 1 ? `${p.name}/${shown(m)}` : shown(m)))]));
}

// 设置变了就重新登记一遍。list 是老格式（一个模型一条），providers 是 API 服务商
// 人民币标价的折成美元时用的汇率（1 美元合多少人民币）；设置里可以改
export const DEFAULT_USD_CNY = 7.2;

export function registerApiModels(list: ApiModel[] = [], providers: ApiProvider[] = [], cliModels: CliModels = {}, usdCny = DEFAULT_USD_CNY) {
  models.clear();
  for (const m of BUILTIN) {
    models.set(m.name, m);
    for (const id of cleanCliModels(cliModels)[m.cli!] ?? []) models.set(`${m.name}/${id}`, { ...m, name: `${m.name}/${id}`, model: id });
  }
  for (const m of list) {
    if (!m?.name || models.get(m.name)?.tools) continue;
    models.set(m.name, { name: m.name, vendor: m.vendor ?? m.name, tools: false, api: m });
  }
  const aliases = providerAliases(providers, [...models.keys()]);
  for (const p of providers) {
    p.models.forEach((m, i) => {
      const name = aliases.get(p)![i];
      if (models.has(name)) return;
      // 花费在内部统一按美元记：人民币标价的先折算
      const usd = (x?: number) => (x === undefined || p.currency !== 'CNY' ? x : x / usdCny);
      models.set(name, { name, vendor: p.vendor ?? p.name, tools: false, api: { name, baseUrl: p.baseUrl, model: m.id, keyEnv: p.keyEnv, keyEnc: p.keyEnc, vendor: p.vendor ?? p.name, priceIn: usd(m.priceIn), priceCached: usd(m.priceCached), priceOut: usd(m.priceOut) } });
    });
  }
}

export function modelInfo(name: string): ModelInfo | undefined {
  const known = models.get(name);
  if (known) return known;
  // 「命令行/模型」写法：目录里没有的（查询失败、重启后、文档没列的）也交给命令行自己验证
  const [cli, ...rest] = (name ?? '').split('/');
  const base = BUILTIN.find((b) => b.cli === cli);
  const id = rest.join('/');
  if (base && isCliModelId(id)) return { ...base, name, model: id };
}
export const modelNames = () => [...models.keys()];

// 登记、修改一个接口模型时的检查。返回整理好的条目；有问题就抛出说得清的错误
export function cleanApiModel(m: Partial<ApiModel>): ApiModel {
  const name = (m.name ?? '').trim();
  if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(name)) throw new Error('名字只能用小写字母、数字、点、- 和 _，不超过 40 个字符');
  if (BUILTIN.some((b) => b.name === name)) throw new Error(`${name} 是自带的命令行代理，换一个名字`);
  const baseUrl = (m.baseUrl ?? '').trim();
  if (!/^https?:\/\/\S+$/.test(baseUrl)) throw new Error('接口地址要以 http:// 或 https:// 开头，比如 https://api.deepseek.com/v1');
  const model = (m.model ?? '').trim();
  if (!model) throw new Error('要填发给接口的模型名');
  const price = (v: unknown, what: string) => {
    if (v === undefined || v === null || v === '') return undefined;
    const n = Number(v);
    if (!(n >= 0)) throw new Error(`${what}要填不小于 0 的数字`);
    return n;
  };
  const keyEnv = (m.keyEnv ?? '').trim() || `GAVEL_KEY_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyEnv)) throw new Error('环境变量名只能用字母、数字和下划线');
  return {
    name, baseUrl, model, keyEnv,
    ...(m.keyEnc ? { keyEnc: m.keyEnc } : {}),
    ...((m.vendor ?? '').trim() ? { vendor: m.vendor!.trim() } : {}),
    ...(price(m.priceIn, '输入价格') !== undefined ? { priceIn: price(m.priceIn, '输入价格') } : {}),
    ...(price(m.priceOut, '输出价格') !== undefined ? { priceOut: price(m.priceOut, '输出价格') } : {}),
    ...(price(m.priceCached, '缓存命中价格') !== undefined ? { priceCached: price(m.priceCached, '缓存命中价格') } : {}),
  };
}

// 登记、修改一个 API 服务商时的检查。返回整理好的条目；有问题就抛出说得清的错误
export function cleanProvider(p: Partial<ApiProvider>): ApiProvider {
  const name = (p.name ?? '').trim();
  if (!name || name.length > 40 || name.includes('/')) throw new Error('API 服务商要有一个名称，不超过 40 个字，不能带 /');
  const baseUrl = (p.baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/\S+$/.test(baseUrl)) throw new Error('接口地址要以 http:// 或 https:// 开头，比如 https://api.deepseek.com/v1');
  const slug = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'PROVIDER';
  const keyEnv = (p.keyEnv ?? '').trim() || `GAVEL_KEY_${slug}`;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyEnv)) throw new Error('环境变量名只能用字母、数字和下划线');
  const seen = new Set<string>();
  const list = (p.models ?? []).map(({ name: shown, ...m }) => {
    const id = (m.id ?? '').trim();
    const name = (shown ?? '').trim();
    // 起的名字和原名一样就不用记
    // 价格是自己填的：同步价格时不覆盖
    const { priceManual, ...rest } = m;
    return { ...rest, id, ...(name && name !== id ? { name } : {}), ...(priceManual && rest.priceIn !== undefined ? { priceManual: true } : {}) };
  }).filter((m) => m.id && !seen.has(m.id) && seen.add(m.id));
  for (const m of list) {
    if (m.name && (m.name.length > 40 || /[\s/]/.test(m.name))) throw new Error(`模型 ${m.id} 的显示名称不能超过 40 个字，不能带空格和 /`);
    for (const k of ['priceIn', 'priceOut', 'priceCached'] as const) if (m[k] !== undefined && !(Number(m[k]) >= 0)) throw new Error(`模型 ${m.id} 的价格要填不小于 0 的数字`);
  }
  return { name, baseUrl, keyEnv, ...(p.keyEnc ? { keyEnc: p.keyEnc } : {}), ...((p.vendor ?? '').trim() ? { vendor: p.vendor!.trim() } : {}), ...(p.currency === 'CNY' ? { currency: 'CNY' as const } : {}), models: list };
}
