// 主进程推给界面的运行视图，以及双方共用的 IPC 类型。界面只引用类型。
import type { CliKind } from './agents.ts';
import type { Answer, Artifact, CardStage, DecisionCard, NoticeLevel, ProgressEvent } from './desk.ts';
import type { StageView } from './engine/status.ts';
import type { Settings } from './settings.ts';
import type { CheckResult } from './template/manage.ts';
import type { OutlineNode } from './template/outline.ts';
import type { Todo } from './todos.ts';

export type { StageView } from './engine/status.ts';

// running 模型在干活；waiting 等拍板；chat 对话积木等你回复；paused 未在运行（可继续）
export type RunStatus = 'running' | 'waiting' | 'chat' | 'paused' | 'error' | 'done';

export interface ChatMsg { who: 'me' | 'model'; text: string }
export interface Notice { level: NoticeLevel; text: string; at: string; stage?: string }

export interface RunView {
  id: string;
  repo: string;
  repoName: string;
  request: string;
  // 流程现在停在哪块积木；走完了是 done
  stage: CardStage;
  // 按执行顺序排好的全部积木
  stages: StageView[];
  // 流程的结构（哪些步骤被循环包着），画流程图用
  outline: OutlineNode[];
  // 等模型干活的时候顺便问的话和回答
  btw: BtwMsg[];
  templateName: string;
  status: RunStatus;
  card?: DecisionCard;
  chat: ChatMsg[];
  log: ProgressEvent[];
  notices: Notice[];
  error?: string;
  costUsd: number;
  // 其中接口调用实际花的；costUsd 减去它是订阅的折算值
  costApiUsd: number;
  // 用过但没有价格的接口模型，它们的花费没算进去
  unpricedModels: string[];
  // 花费上限，没有就不限
  budgetUsd?: number;
  // 角色 → 模型
  roles: Record<string, string>;
  editableRoles?: { id: string; label: string; optional?: boolean }[];
  // git：在仓库的工作区里干活，交付是合并；folder：在文件夹的副本里干活，交付是放回文件夹
  workspaceKind: 'git' | 'folder';
  branch: string;
  worktree: string;
  baseSha: string;
  merged: boolean;
}

// 顺便问一句：不打断正在干活的模型，另起一个只读的会话来答
export interface BtwMsg { q: string; a?: string; error?: string; model: string }

export interface StageArtifacts { artifacts: Artifact[]; layout?: 'compare' }

// 新建运行时可选的流程模板
export interface TemplateView {
  id: string;
  name: string;
  description?: string;
  // 角色和它默认用的模型（已经套上了你上次的选择）
  // 属于哪个领域（写代码、写文档），以及在什么里面干活
  domainLabel: string;
  workspace: 'git' | 'folder';
  roles: { name: string; label: string; default: string; optional?: boolean }[];
  // 你给这个流程存过自己的模型选择
  rolesSaved?: boolean;
  // 除需求之外的参数，新建时可以改
  params: { name: string; label: string; default?: string }[];
  // 模板里写的花费上限（美元）
  budgetUsd?: number;
  // 流程的结构，画流程图用
  outline: OutlineNode[];
  builtin: boolean;
  // 模板写错了时的原因，这种模板不能用
  error?: string;
}

export type { CheckResult } from './template/manage.ts';
export type { OutlineNode } from './template/outline.ts';

// 待办和它的进展。进展不单独记，看它对应的那次运行
export interface TodoView extends Todo {
  repoName: string;
  // new 还没跑；其余跟着运行走；gone 对应的运行找不到了
  status: 'new' | RunStatus | 'gone';
  // 运行现在停在哪一步
  stageName?: string;
}

// 设置页里看到的接口模型。密钥不会传到界面，只告诉你有没有
export interface ApiModelView {
  name: string;
  baseUrl: string;
  model: string;
  keyEnv: string;
  vendor?: string;
  priceIn?: number;
  priceOut?: number;
  // 密钥从哪来：saved 在这里填过并加密存着；env 来自环境变量；none 还没有
  key: 'saved' | 'env' | 'none';
}

// 设置页里看到的 API 服务商。密钥不会传到界面，只告诉你有没有
export interface ProviderView {
  name: string;
  baseUrl: string;
  keyEnv: string;
  vendor?: string;
  currency?: 'CNY';
  // id：发给接口的模型名；name：自己起的显示名称；alias：选模型时实际看到的名字（重名时前面带服务商）
  models: { id: string; name?: string; alias: string; priceIn?: number; priceOut?: number; priceCached?: number; priceManual?: boolean }[];
  key: 'saved' | 'env' | 'none';
}

export interface EnvCheck {
  agent: CliKind;
  path: string;
  version?: string;
  loginStatus?: string;
  ping?: string;
  error?: string;
}

export interface GavelApi {
  listRuns(): Promise<RunView[]>;
  listTemplates(): Promise<TemplateView[]>;
  // 模板的查看和编辑。自带的模板只读，要改先复制一份
  readTemplate(id: string): Promise<string>;
  checkTemplate(id: string | null, text: string): Promise<CheckResult>;
  saveTemplate(id: string, text: string): Promise<void>;
  copyTemplate(fromId: string, newId: string): Promise<void>;
  // 一句话生成流程：模型照着写法参考写，写错了自己改（最多 3 次）；baseId 给了就在那份模板的基础上改
  generateTemplate(request: string, model: string, baseId?: string): Promise<{ text: string; check: CheckResult; tries: number }>;
  // 导出成 .gavel-flow 文件（会弹出另存为），返回存到了哪；取消返回 null
  exportTemplate(id: string): Promise<string | null>;
  // 导入：先选文件、看预览（会执行的命令、提示词、流程图），确认后再写进自己的模板
  pickImport(): Promise<{ text: string; preview: import('./template/bundle.ts').BundlePreview } | null>;
  importTemplate(text: string, id: string, overwrite?: boolean): Promise<void>;
  deleteTemplate(id: string): Promise<void>;
  // 检查角色选的模型是否满足模板的约束：errors 不能开始，warnings 只是提醒
  checkRoles(templateId: string, roles: Record<string, string>): Promise<{ errors: string[]; warnings: string[] }>;
  newRun(repo: string, request: string, templateId: string, roles: Record<string, string>, opts?: { params?: Record<string, string>; budgetUsd?: number; pageCheck?: boolean; decisionsByStage?: Record<string, string> }): Promise<string>;
  // 可以绑到角色上的模型：两个命令行代理，加上设置里登记的接口模型
  // available：这台机器上用得了（命令行装好了、接口模型有密钥）
  listModels(refresh?: boolean): Promise<{ name: string; label?: string; tools: boolean; unpriced?: boolean; available?: boolean }[]>;
  // 新建时每一步用什么模型：picked 是这次自己选的（不动），其余用流程默认，用不了的换成能用的
  fillRoles(templateId: string, picked?: Record<string, string>): Promise<{ roles: Record<string, string>; replaced: { role: string; from: string; to: string }[] }>;
  // 存成这个流程的默认模型；reset 回到流程自带的
  saveRoles(templateId: string, roles: Record<string, string>): Promise<void>;
  resetRoles(templateId: string): Promise<void>;
  // 各个订阅现在的额度用量
  quotas(): Promise<import('./quota.ts').Quota[]>;
  // API 服务商：一个地址一把密钥，下面挂多个模型
  listProviders(): Promise<ProviderView[]>;
  // 向服务商查价格并写进它下面的模型；查不到返回 null
  syncPrices(name: string): Promise<{ count: number; source: string; currency: 'CNY' | 'USD' } | null>;
  // original：改名时给出原来的名字；key：新填的密钥，不传就保留原来的
  saveProvider(p: Omit<ProviderView, 'key' | 'models'> & { models: { id: string; name?: string; priceIn?: number; priceOut?: number; priceCached?: number; priceManual?: boolean }[] }, key?: string, original?: string): Promise<void>;
  removeProvider(name: string): Promise<void>;
  // 向接口要它有哪些模型
  fetchProviderModels(name: string): Promise<string[]>;
  // 早先一个模型一条的写法：登记、修改、删除、试着调用一次
  listApiModels(): Promise<ApiModelView[]>;
  // key：新填的密钥；不传就保留原来的
  saveApiModel(m: Omit<ApiModelView, 'key'>, key?: string): Promise<void>;
  removeApiModel(name: string): Promise<void>;
  testApiModel(name: string): Promise<string>;
  resume(id: string): Promise<void>;
  changeRunModels(id: string, roles: Record<string, string>): Promise<void>;
  // 顺便问一句。回答会出现在这次运行的 btw 里
  btw(id: string, question: string): Promise<void>;
  listTodos(): Promise<TodoView[]>;
  addTodo(t: { text: string; repo: string; templateId?: string }): Promise<void>;
  removeTodo(id: string): Promise<void>;
  // 用待办的内容新建一次运行，返回运行编号
  runTodo(id: string, templateId: string, opts?: { roles?: Record<string, string>; params?: Record<string, string>; budgetUsd?: number }): Promise<string>;
  answer(id: string, a: Answer): Promise<void>;
  chat(id: string, text: string | null): Promise<void>;
  pickRepo(): Promise<string | null>;
  // 这个地方能不能直接当工作区用；不能的话缺什么（文件夹不存在、不是仓库、没有提交）
  inspectWorkspace(path: string, templateId: string): Promise<{ ok: true } | { ok: false; step: string; message: string }>;
  // 把缺的补上。调用前要先让用户确认
  initWorkspace(path: string, templateId: string): Promise<void>;
  readFile(path: string): Promise<string>;
  // 预览一个文档：docx 转成网页片段，其余的原样给文本
  previewFile(path: string): Promise<{ kind: 'html' | 'text'; content: string }>;
  writeFile(path: string, content: string): Promise<void>;
  openPath(path: string): Promise<void>;
  getSettings(): Promise<Settings & { env: { claudeConfigDir?: string } }>;
  saveSettings(s: Settings): Promise<void>;
  checkEnv(ping: boolean): Promise<EnvCheck[]>;
  loginCodex(): Promise<string | undefined>;
  // 首次打开的引导走完或跳过了，之后不再自动出现
  finishOnboarding(): Promise<void>;
  stageArtifacts(id: string, stage: string): Promise<StageArtifacts>;
  onRun(cb: (v: RunView) => void): () => void;
}
