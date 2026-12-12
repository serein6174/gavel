// 个人设置：~/.gavel/settings.json，命令行与桌面版共用。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { commands } from './agents.ts';
import { legacyRoles } from './legacy.ts';
import { HOME, type RunState } from './store.ts';

export type AgentAssign = RunState['agents'];

export interface Settings {
  claudePath?: string;
  codexPath?: string;
  claudeConfigDir?: string;
  // 旧版设置：按固定五阶段选的默认模型，读到时换算成默认模板的角色
  defaultAgents?: AgentAssign;
  // 每个模板各自记住的默认模型：模板编号 → 角色 → 模型
  defaultRoles?: Record<string, Record<string, string>>;
}

// 新建运行时某个模板默认用哪些模型（没设过的角色用模板自己的默认值）
export function rolesFor(s: Settings, templateId: string): Record<string, string> {
  if (s.defaultRoles?.[templateId]) return s.defaultRoles[templateId];
  return templateId === 'default' && s.defaultAgents ? legacyRoles(s.defaultAgents) : {};
}

export const DEFAULT_AGENTS: AgentAssign = { brief: 'claude', planA: 'claude', planB: 'codex', review: 'claude', exec: 'claude', verify: 'codex' };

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
  if (s.claudeConfigDir) process.env.CLAUDE_CONFIG_DIR = s.claudeConfigDir;
}
