// 个人设置：~/.gavel/settings.json，命令行与桌面版共用。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { commands } from './agents.ts';
import { legacyRoles } from './legacy.ts';
import { registerApiModels, type ApiModel, type ApiProvider, type CliModels } from './models.ts';
import { HOME } from './store.ts';

// 旧版设置里的「阶段 → 模型」
export type AgentAssign = Record<string, string>;

export interface Settings {
  claudePath?: string;
  codexPath?: string;
  geminiPath?: string;
  // 命令行代理下面额外可选的模型，比如 { claude: ['opus', 'sonnet'] }
  cliModels?: CliModels;
  // 1 美元合多少人民币：人民币标价的服务商折成美元时用，不写按 7.2
  usdCny?: number;
  claudeConfigDir?: string;
  // 首次打开的引导走完或跳过了
  onboarded?: boolean;
  // 旧版设置：按固定五阶段选的默认模型，读到时换算成默认模板的角色
  defaultAgents?: AgentAssign;
  // 每个模板各自记住的默认模型：模板编号 → 角色 → 模型
  defaultRoles?: Record<string, Record<string, string>>;
  // 走接口的模型（兼容 OpenAI 格式）。密钥不写在这里，写存放密钥的环境变量名
  apiModels?: ApiModel[];
  // API 服务商：一个地址一把密钥，下面挂多个模型。桌面版的设置页管的是这个；上面的 apiModels 是早先一个模型一条的写法，仍然认
  apiProviders?: ApiProvider[];
  // 已经允许过的命令（仓库 + 命令的指纹），模板里的跑命令步骤第一次执行前会问
  allowedCommands?: string[];
}

// 新建运行时某个模板默认用哪些模型（没设过的角色用模板自己的默认值）
export function rolesFor(s: Settings, templateId: string): Record<string, string> {
  if (s.defaultRoles?.[templateId]) return s.defaultRoles[templateId];
  return templateId === 'default' && s.defaultAgents ? legacyRoles(s.defaultAgents) : {};
}

const file = join(HOME, 'settings.json');

export async function loadSettings(): Promise<Settings> {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return {}; }
}

export async function saveSettings(s: Settings) {
  await mkdir(HOME, { recursive: true });
  await writeFile(file, JSON.stringify(s, null, 2));
  applySettings(s);
}

// 只覆盖设置里填了的项，没填就沿用环境
export function applySettings(s: Settings) {
  if (s.claudePath) commands.claude = s.claudePath;
  if (s.codexPath) commands.codex = s.codexPath;
  if (s.geminiPath) commands.gemini = s.geminiPath;
  if (s.claudeConfigDir) process.env.CLAUDE_CONFIG_DIR = s.claudeConfigDir;
  registerApiModels(s.apiModels, s.apiProviders, s.cliModels, s.usdCny && s.usdCny > 0 ? s.usdCny : undefined);
}

export async function rememberRoles(templateId: string, roles: Record<string, string>) {
  const s = await loadSettings();
  await saveSettings({ ...s, defaultRoles: { ...s.defaultRoles, [templateId]: roles } });
}
