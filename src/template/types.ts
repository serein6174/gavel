// 流程模板的数据结构。模板描述有哪些积木、谁来做、怎么循环；不含任何本机设置。
import type { Pack } from '../packs/types.ts';

export type Kind = 'chat' | 'parallel' | 'judge' | 'split' | 'execute' | 'verify' | 'run' | 'deliver';
export const KINDS: Kind[] = ['chat', 'parallel', 'judge', 'split', 'execute', 'verify', 'run', 'deliver'];

// always 每次都等你拍板；on-issue 出状况才叫你；auto 不叫你（到循环上限、超预算、出错时仍然会叫）
export type Gate = 'always' | 'on-issue' | 'auto';

// read+run：只读，但允许跑命令（复核跑测试），跑完由引擎检查并还原工作区
export type AccessSpec = 'none' | 'read' | 'read+run' | 'write';

export interface StageSpec {
  id: string;
  name: string;
  kind: Kind;
  // parallel、judge 用 roles，其余用 role；run、deliver 都不用
  role?: string;
  roles?: string[];
  access?: AccessSpec;
  // 'params.<参数名>' 或前面某块积木的编号
  inputs: string[];
  // 仅 judge：被比较的那块 parallel 积木
  candidates?: string;
  // 提示词：'builtin:<名字>' 或相对模板目录的文件
  system?: string;
  prompt?: string;
  // 仅 chat：把对话浓缩成产出时用的提示词
  finalize?: string;
  // 仅 execute：带着待修复问题再跑时用的提示词
  fix?: string;
  // 仅 execute：按哪块 split 积木拆出的任务清单分头做；每条任务由哪个角色复核；同时做几条（默认 3）
  split?: string;
  task_review?: string;
  parallel?: number;
  output?: { type: string };
  // 仅 judge
  mode?: 'merge';
  anonymize?: boolean;
  // 仅 parallel：拍板时不告诉你哪份是哪个模型出的，定了再揭晓。默认开
  blind?: boolean;
  // 仅 run：在工作区里执行的命令，可以用 ${params.<参数名>}；超时秒数默认 600
  command?: string;
  timeout_sec?: number;
  // 仅 deliver
  // merge：合并分支（代码）；export：把成稿放回文件夹（文档）
  action?: 'merge' | 'export';
  requires?: string[];
  gate: Gate;
}

export interface LoopSpec {
  loop: string;
  name: string;
  max: number;
  // '<积木编号>.passed'，多个用 and 连接
  until: string;
  // 退出条件不满足时，把 from 的问题清单交给 to，再跑一轮
  // escalate：同一项连续两轮没过时，换这个角色的模型来修（角色没绑模型就不换）
  feedback: { from: string[]; to: string; escalate?: string };
  on_max: 'gate';
  stages: NodeSpec[];
}

export type NodeSpec = StageSpec | LoopSpec;

export const isLoop = (n: NodeSpec): n is LoopSpec => 'loop' in n;

export interface Constraint {
  differ: string[];
  by: 'model' | 'vendor';
  level: 'require' | 'prefer';
  // 不满足时显示的文字，不写则自动生成
  message?: string;
}

export interface Template {
  gavel: 1;
  // 属于哪个领域（写代码、写文档……），决定用哪套产物类型、提示词和工作区
  domain: string;
  pack: Pack;
  // 模板目录名
  id: string;
  name: string;
  description?: string;
  // 运行参数：request 是需求本身；其他参数要么有默认值，要么新建运行时给
  params: Record<string, { type: 'text'; label?: string; default?: string }>;
  // 花费上限（美元）。到了会停下来问你
  limits?: { budget_usd?: number };
  // 角色：默认用哪个模型，以及给人看的名字
  // optional：可以不绑模型（default 写空字符串），用到它的功能就不启用
  roles: Record<string, { default: string; label?: string; optional?: boolean }>;
  constraints: Constraint[];
  stages: NodeSpec[];
  dir: string;
  // template.yaml 与它引用的非内置提示词文件内容的 sha256
  hash: string;
}

export interface Issue {
  // 出问题的位置，如 stages[3].stages[0].inputs[1]
  path: string;
  line?: number;
  message: string;
}

export class TemplateError extends Error {
  issues: Issue[];
  constructor(dir: string, issues: Issue[]) {
    super(`模板 ${dir} 有 ${issues.length} 个问题：\n` + issues.map((i) => `  ${i.line ? `第 ${i.line} 行 ` : ''}${i.path ? `${i.path}：` : ''}${i.message}`).join('\n'));
    this.issues = issues;
  }
}
