// 可用的模型：两个命令行代理是内置的，走接口的模型在设置里登记。角色绑定时按名字找。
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
}

export interface ModelInfo {
  name: string;
  vendor: string;
  // true：命令行代理，读写仓库、跑命令都是它自己来。false：走接口的模型，这些由 Gavel 替它做
  tools: boolean;
  api?: ApiModel;
}

const BUILTIN: ModelInfo[] = [
  { name: 'claude', vendor: 'anthropic', tools: true },
  { name: 'codex', vendor: 'openai', tools: true },
];

const models = new Map<string, ModelInfo>(BUILTIN.map((m) => [m.name, m]));

// 设置变了就重新登记一遍
export function registerApiModels(list: ApiModel[] = []) {
  models.clear();
  for (const m of BUILTIN) models.set(m.name, m);
  for (const m of list) {
    if (!m?.name || models.get(m.name)?.tools) continue;
    models.set(m.name, { name: m.name, vendor: m.vendor ?? m.name, tools: false, api: m });
  }
}

export const modelInfo = (name: string) => models.get(name);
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
  };
}
