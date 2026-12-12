// 可用的模型：两个命令行代理是内置的，走接口的模型在设置里登记。角色绑定时按名字找。
export interface ApiModel {
  // 绑定角色时用的名字
  name: string;
  // 兼容 OpenAI 格式的接口地址，如 https://api.deepseek.com/v1
  baseUrl: string;
  // 发给接口的模型名
  model: string;
  // 存放密钥的环境变量名。密钥本身不进设置文件
  keyEnv: string;
  // 属于哪家厂商，用来检查「要用不同厂商」的约束；不写就用 name
  vendor?: string;
  // 每百万 token 的美元价格，写了才能统计花费
  priceIn?: number;
  priceOut?: number;
}

export interface ModelInfo {
  name: string;
  vendor: string;
  // 命令行代理能读写仓库、跑命令；走接口的模型只能看提示词里给它的内容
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
