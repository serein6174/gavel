# M2a 引擎解释器化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把写死的五步流程改成「引擎解释一份模板文件」，默认五步的行为不变，并且不改引擎代码、只写模板就能跑通新流程。

**Architecture:** 模板（YAML）描述积木、角色、循环；引擎按「执行顺序里第一个无效的积木」推进，积木是否有效由输入指纹算出来，不再手动清完成标记。六种积木各一个处理器，提示词和产物类型收进「代码领域包」，git 操作收进工作区接口。先用假模型给现有引擎录一份基线，之后每一步都拿基线对照。

**Tech Stack:** TypeScript（Node ≥ 24 直接运行 `.ts`）、`node:test`、新增依赖 `yaml`（^2）、Electron + React（界面只做最小改动）、Playwright（已有界面测试）。

**Spec:** `docs/流程自定义设计.md`（第 2、3、4、8 节）；现状见 `docs/产品设计.md`。

## Global Constraints

- 状态存文件，不引入 SQLite。
- 阶段之间只传定稿文件，不传聊天记录；会话续接只允许在同一块积木内部。
- 引擎核心不直接调用 `src/git.ts`，只通过工作区接口；产物类型和提示词只来自领域包，引擎核心里不出现 `brief`、`plan` 这些字面量。
- 模板不能设置权限模式、命令路径、环境变量、模型接口地址。
- M2a 的 `gate` 只支持 `always`。模板里出现 `on-issue`、`auto`、`run`、`limits`、`when`、`checklist`、`rubric`、`tally`、`exclude_own`、循环上的 `gate` 时，校验报「M2b 才支持」，不能静默忽略。
- 以下界面文案被现有界面测试用来定位，必须逐字保留：`定方向`、`拍板：方向简报`、`通过，进入规划`、`拍板：两份方案`、`都送去评审`、`拍板：定稿方案`、`通过定稿`、`拍板：主笔产出`、`交给复核`、`拍板：复核结论`、`接受`、`合并到仓库`、`先不合并`、`已完成`。
- 代码注释和提交信息用中文，风格跟现有代码一致；提交信息不加 Claude 署名。提交只在本地，推送等用户说。
- 会打开应用窗口的测试（`test/gui-*.mjs`）和真实调用模型的测试，跑之前先问用户。

**经批准的行为变化（除此之外，基线对照出现差异都算缺陷）：**

1. 运行目录布局改变（见 Task 5）；旧格式的运行在第一次被读到时自动转换成新格式（见 Task 7），之后可以照常续跑和查看历史。
2. （已取消）主笔和复核绑定同一个模型仍然只是警告，和现在一样。默认模板里这条约束的级别是 `prefer`。
3. 合并的决策记录记在 `merge` 积木上，不再记在 `verify` 上。
4. 人工编辑产出记为一次新的尝试（作者 `human`），不再原地改文件。

## Review Focus

1. **运行到一半进程被杀**：续跑时，状态为 `running` 的尝试要标成 `interrupted` 并重来；如果被打断的是主笔，工作区里的半成品要先还原到上一次提交。→ Task 6 Step 7
2. **模板写错**（缩进错、引用了不存在的积木、角色没定义）：报错要指到行，并且不留下半个运行目录或工作区。→ Task 2 Step 1、Task 7 Step 3
3. **用户把定稿编辑成空文件**：不能当作通过，卡片要提示并保持原定稿。→ Task 6 Step 7
4. **命令行和桌面版同时打开同一个运行**（README 明说两边共用数据）：第二个打开的要得到明确报错，不能两个驱动同时写状态。→ Task 5 Step 5
5. **打包后的应用找不到模板和提示词文件**（开发模式按源码路径读，打包后路径不同）：构建后启动，模板列表不能为空。→ Task 8 Step 6

---

## File Structure

| 文件 | 职责 |
|---|---|
| `src/fake-agent.ts`（新） | 假模型：按脚本返回结果，记录每次调用 |
| `src/paths.ts`（新） | 应用根目录、内置模板目录、用户模板目录 |
| `src/template/types.ts`、`load.ts`、`validate.ts`（新） | 模板的类型、读取、校验、角色绑定检查 |
| `templates/default/template.yaml`、`templates/quick/template.yaml`（新） | 内置模板：默认五步、小改动两步 |
| `src/packs/types.ts`、`src/packs/code/index.ts`、`src/packs/code/prompts/*.md`（新） | 领域包接口；代码领域的产物类型和提示词 |
| `src/workspace.ts`（新） | 工作区接口和 git 实现 |
| `src/state.ts`（新） | 运行状态 v2、尝试记录、输入指纹、有效性、事件日志、运行锁 |
| `src/engine/driver.ts`、`src/engine/kinds/*.ts`、`src/engine/card.ts`（新） | 驱动循环、六种积木处理器、卡片文案 |
| `src/desk.ts`、`src/runs.ts`、`src/cli.ts`、`src/view.ts`、`src/settings.ts`、`src/agents.ts`（改） | 类型从固定阶段改成字符串编号；新建运行带模板和角色 |
| `src/stages.ts`、`src/prompts.ts`（删，Task 7） | 被解释器和领域包取代 |
| `electron/run-manager.ts`、`electron/main.ts`、`electron/preload.ts`、`renderer/src/api.ts`、`Pipeline.tsx`、`Sidebar.tsx`、`NewRun.tsx`、`RunPage.tsx`、`CardPanel.tsx`（改） | 阶段列表、角色、历史产出改为由数据驱动 |
| `test/engine/*.test.ts`、`test/engine/scripted-desk.ts`、`test/engine/golden/*.json`、`test/fixtures/templates/*`（新） | 引擎测试、基线、测试用模板 |

---

### Task 1: 假模型、脚本拍板台、现有引擎的基线

**Files:**
- Create: `src/fake-agent.ts`、`test/engine/scripted-desk.ts`、`test/engine/helpers.ts`、`test/engine/golden-default.test.ts`、`test/engine/golden/default-happy.json`、`test/engine/golden/default-detours.json`、`test/engine/fake/default.json`
- Modify: `src/agents.ts`（`callAgent`）、`package.json`（`test` 脚本）

**Interfaces:**
- Produces:
  - 环境变量 `GAVEL_FAKE_AGENTS=<脚本.json>`：设置后 `callAgent` 全部转给假模型。
  - 脚本格式：`{ "responses": [{ "when": string, "text": string, "structured"?: object, "writes"?: Record<string,string>, "times"?: number }] }`。`when` 是在 `system + "\n" + prompt` 里查找的子串；按顺序取第一条匹配且未用完的（`times` 默认不限）；没有匹配就抛错并带上提示词前 200 字。`writes` 的键是相对 `cwd` 的路径。`sessionId` 返回 `fake-<序号>`。
  - 每次调用追加一行到 `<脚本>.calls.jsonl`：`{ agent, access, cwd, system, prompt, resume, hasSchema }`。
  - `class ScriptedDesk implements Desk`：`new ScriptedDesk({ chat: (string|null)[], answers: { title: string; answer: Answer; write?: string }[] })`；`decide` 时断言卡片标题包含 `title`，`write` 有值时把它写进所选动作的 `editPath`；属性 `cards: { stage, title, actions: string[], artifacts: { kind, label }[], backTo?, issues? }[]` 和 `notices: { level, text }[]`。
  - `helpers.ts`：`makeRepo(): Promise<string>`（临时 git 仓库，一个文件一次提交）、`normalize(obj, { home, repo, runId }): unknown`（把路径、运行编号、提交号、时间替换成占位符）、`readCalls(script): Call[]`。

- [ ] **Step 1: 写基线测试（先让它因为缺假模型而失败）**

两个场景，都用 `GAVEL_HOME=<临时目录>` 和现有的 `createRun` + `drive`：

```ts
test('默认五步：一路通过', async () => {
  // chat: ['再想想', null]；answers 依次：方向简报→y，两份方案→y，定稿方案→y，主笔产出→y，复核结论→y，合并到仓库→n
  assert.deepEqual(normalize({ cards: desk.cards, calls: readCalls(script), decisions: s.decisions.map(d => [d.stage, d.action]) }, ctx), golden('default-happy'));
});

test('默认五步：绕路', async () => {
  // 方向简报→e（write 新内容）→y
  // 两份方案→r（text '更细一点'）→na
  // 定稿方案（评审跳过）→b（stage 'plan'）
  // 两份方案→y
  // 定稿方案→a→r（text '重评'）→y
  // 主笔产出→r（text '补测试'）→y
  // 复核结论→f（issues 取第一条，text '尽快'）
  // 主笔产出→y，复核结论→y，合并到仓库→n
});
```

基线文件不存在时测试把结果写出来并失败一次（提示「已生成基线，请人工检查后重跑」）。

- [ ] **Step 2: 跑一次确认失败** — `node --test test/engine/golden-default.test.ts`，预期因 `GAVEL_FAKE_AGENTS` 未实现而调用真实命令行失败或超时前报错。
- [ ] **Step 3: 实现 `src/fake-agent.ts` 的 `callFake(c: AgentCall): Promise<AgentResult>`，并在 `callAgent` 开头判断环境变量。**
- [ ] **Step 4: 写 `test/engine/fake/default.json`**：为创意对话、简报浓缩（符合 `briefSchema`，两条验收标准）、规划（两次）、评审（符合 `reviewSchema`）、主笔（`writes` 新增一个文件）、修复（`writes` 改同一个文件）、复核（第一次 `verdict` 非 `pass` 带两条 `issues`，第二次 `pass`）各准备响应。
- [ ] **Step 5: 生成基线并人工检查** — 重跑两次：第一次生成、第二次通过。检查 `default-detours.json` 里卡片顺序和上面脚本一致，主笔被打回那次调用带 `resume`。
- [ ] **Step 6: 把 `package.json` 的 `test` 改成 `node --test test/engine/*.test.ts`，运行 `npm test` 和 `npm run typecheck`，都通过。**
- [ ] **Step 7: Commit** — `M2a-1：假模型与现有引擎的行为基线`

---

### Task 2: 模板格式、读取与校验

**Files:**
- Create: `src/paths.ts`、`src/template/types.ts`、`src/template/load.ts`、`src/template/validate.ts`、`templates/default/template.yaml`、`templates/quick/template.yaml`、`test/engine/template.test.ts`、`test/fixtures/templates/three-planners/template.yaml`、`test/fixtures/templates/bad-*/template.yaml`
- Modify: `src/cli.ts`（新增 `gavel template check <目录>`）、`package.json`（依赖 `yaml`）

**Interfaces:**
- Produces（`src/template/types.ts`）：

```ts
export type Kind = 'chat' | 'parallel' | 'judge' | 'execute' | 'verify' | 'deliver';
export type AccessSpec = 'none' | 'read' | 'read+run' | 'write';
export interface StageSpec {
  id: string; name: string; kind: Kind;
  role?: string; roles?: string[];        // parallel、judge 用 roles，其余用 role；deliver 都不用
  access?: AccessSpec;
  inputs: string[];                        // 'params.request' 或积木编号
  candidates?: string;                     // 仅 judge：一个 parallel 积木的编号
  system?: string; prompt?: string;        // 'builtin:<名字>' 或相对模板目录的路径
  finalize?: string;                       // 仅 chat：浓缩成产出时用的提示词
  output?: { type: string };
  mode?: 'merge'; anonymize?: boolean;     // 仅 judge
  action?: 'merge'; requires?: string[];   // 仅 deliver
  gate: 'always';
}
export interface LoopSpec { loop: string; name: string; max: number; until: string; feedback: { from: string[]; to: string }; on_max: 'gate'; stages: NodeSpec[] }
export type NodeSpec = StageSpec | LoopSpec;
export interface Template {
  gavel: 1; id: string; name: string; description?: string;
  params: Record<string, { type: 'text'; label?: string }>;
  roles: Record<string, { default: string }>;
  constraints: { differ: string[]; by: 'model' | 'vendor'; level: 'require' | 'prefer' }[];
  stages: NodeSpec[];
  dir: string; hash: string;               // hash：template.yaml 与它引用的非内置提示词文件内容的 sha256
}
export interface Issue { path: string; line?: number; message: string }
export class TemplateError extends Error { issues: Issue[] }
```

- `load.ts`：`loadTemplate(dir: string, pack: Pack): Promise<Template>`（校验不过抛 `TemplateError`）；`listTemplates(): Promise<{ id; name; description?; roles: { name: string; default: string }[]; builtin: boolean }[]>`（内置目录 + `~/.gavel/templates/`，同名时用户的优先）。
- `validate.ts`：`validate(doc: unknown, pack: Pack, lineOf: (path: string) => number | undefined): Issue[]`；`order(t: Template): StageSpec[]`（执行顺序）；`loopsOf(t: Template, stageId: string): LoopSpec[]`（由外到内）；`checkBindings(t: Template, roles: Record<string, string>): { errors: string[]; warnings: string[] }`；`VENDOR: Record<string, string>`（`claude → anthropic`、`codex → openai`）。
- `paths.ts`：`ROOT`（`process.env.GAVEL_ROOT ?? 源码上一级`）、`BUILTIN_TEMPLATES = join(ROOT, 'templates')`、`USER_TEMPLATES = join(HOME, 'templates')`。
- Consumes: `Pack`（Task 3 定义）。本任务先在 `src/packs/types.ts` 里放接口声明，测试里用一个只含类型名的桩。

校验规则（每条一个坏模板夹具）：`gavel` 必须是 1；编号唯一且只含小写字母数字和 `-`；`inputs`、`candidates`、`feedback`、`requires`、`until` 引用的编号都存在；只能引用执行顺序在自己之前的积木；`role(s)` 在 `roles` 里有定义；`output.type` 在领域包里存在；各积木类型的输入输出类型匹配（`judge` 的输出类型等于候选的类型；`execute` 输出 `changeset`；`verify` 输出 `findings`；`deliver` 的输入是 `changeset`）；`feedback.from` 和 `feedback.to` 都在该循环体内；`until` 只接受 `<编号>.passed` 用 `and` 连接；`deliver` 最多一个且在最后；`parallel` 至少两个角色；Global Constraints 里列的 M2b 字段报「M2b 才支持」，其他未知字段报「未知字段」。

- [ ] **Step 1: 写失败的测试**

```ts
test('默认模板通过校验', async () => { const t = await loadTemplate(join(BUILTIN_TEMPLATES, 'default'), stubPack); assert.deepEqual(order(t).map(s => s.id), ['brief', 'plan', 'review', 'exec', 'verify', 'merge']); assert.deepEqual(loopsOf(t, 'verify').map(l => l.loop), ['fix']); });
test('小改动模板通过校验', …);        // order: ['exec', 'verify', 'merge']
test('三规划者夹具通过校验', …);       // order: ['plan', 'review', 'exec', 'verify', 'merge']
for (const [dir, expected] of [['bad-ref', '引用了不存在的积木 planx'], ['bad-role', '角色 judge2 没有定义'], ['bad-type', 'judge 的输出类型'], ['bad-order', '只能引用排在它前面的积木'], ['bad-gate', 'M2b 才支持'], ['bad-unknown', '未知字段'], ['bad-yaml', '第 7 行']] ) test(dir, …);   // 断言 issues[0].message 包含 expected，且 bad-ref 的 line 等于夹具里那一行
test('主笔和复核同模型：require 报错，prefer 只警告', () => { … checkBindings … });
```

- [ ] **Step 2: 跑测试确认失败** — `node --test test/engine/template.test.ts`
- [ ] **Step 3: 写两份内置模板和夹具。** `default` 即设计稿 4.2 的子集：去掉 `limits`、`rubric`、`checklist`；`exec.inputs` 为 `[brief, review]`，`verify.inputs` 为 `[brief, review, exec]`（和现有提示词实际用到的输入一致）；`review.inputs` 为 `[brief]`；约束是 `author ≠ reviewer`（`model`，`prefer`，警告文案沿用现在的「注意：复核与主笔是同一个模型」）和两个规划者（`vendor`，`prefer`）；角色默认值取自现有 `DEFAULT_AGENTS`。`quick`：`exec`（`inputs: [params.request]`，提示词 `builtin:execute-from-request`）→ `verify`（`inputs: [params.request, exec]`，提示词 `builtin:verify-from-request`），同样包在 `fix` 循环里，最后 `merge`。
- [ ] **Step 4: 实现读取、校验、`gavel template check`。** 行号用 `yaml` 的 `parseDocument` + `LineCounter` 取。
- [ ] **Step 5: 跑测试确认通过；`./bin/gavel template check templates/default` 输出「通过」，对坏夹具输出带行号的问题并以非零退出。**
- [ ] **Step 6: Commit** — `M2a-2：模板格式、读取与校验，内置默认五步和小改动模板`

---

### Task 3: 代码领域包，提示词模板化

**Files:**
- Create: `src/packs/types.ts`（补全）、`src/packs/code/index.ts`、`src/packs/code/prompts/{brief-system,brief-finalize,plan-system,plan,judge-system,judge-merge,execute-system,execute,fix,verify-system,verify,execute-from-request,verify-from-request}.md`、`test/engine/pack.test.ts`

**Interfaces:**
- Produces：

```ts
export interface ArtifactType { label: string; file: string; view: 'markdown' | 'diff' | 'review' | 'verify'; schema?: object; render?: (structured: any, extra?: any) => string }
export interface Pack { name: string; types: Record<string, ArtifactType>; prompts: Record<string, string> }
export function renderPrompt(tpl: string, vars: Record<string, string | undefined>): string;
export const codePack: Pack;   // types: text, brief, plan, scores, changeset, findings
```

`renderPrompt` 规则：`{{名字}}` 替换成值；`{{#名字}}…{{/名字}}` 在值为空或未提供时整段删除，否则保留段内内容；模板里出现了没提供、又不在条件段里的变量就抛错。

- Consumes: 现有 `src/prompts.ts` 的常量、格式定义和渲染函数（本任务只读不删）。

- [ ] **Step 1: 写失败的测试** — 对每个现有提示词函数断言逐字节相等：

```ts
assert.equal(renderPrompt(codePack.prompts['plan'], { brief: B }), P.planPrompt(B));
assert.equal(renderPrompt(codePack.prompts['plan'], { brief: B, feedback: F }), P.planPrompt(B, F));
// judge-merge ↔ reviewPrompt（有无 feedback）、execute ↔ execPrompt、fix ↔ fixPrompt、verify ↔ verifyPrompt
// 以及 codePack.prompts['plan-system'] === P.PLAN_SYSTEM 等五个系统提示词、brief-finalize
assert.deepEqual(codePack.types.brief.schema, P.briefSchema);   // findings ↔ verifySchema，scores ↔ reviewSchema
assert.throws(() => renderPrompt('{{缺}}', {}), /缺/);
```

- [ ] **Step 2: 跑测试确认失败。**
- [ ] **Step 3: 把提示词搬成 `.md` 模板，格式定义和渲染函数搬进 `codePack.types`。** `execute-from-request` 和 `verify-from-request` 是新写的：在 `execute`、`verify` 的基础上把「简报 + 定稿方案」换成「需求原文」，复核清单改为「从需求里逐条提取要求」。`.md` 文件在模块加载时用 `ROOT` 拼路径同步读入。
- [ ] **Step 4: 跑测试确认通过；`npm test` 全过（基线不受影响）。**
- [ ] **Step 5: Commit** — `M2a-3：代码领域包，提示词改为模板文件`

---

### Task 4: 工作区接口

**Files:**
- Create: `src/workspace.ts`、`test/engine/workspace.test.ts`
- Modify: `src/stages.ts`、`src/runs.ts`（改为通过接口调用）

**Interfaces:**
- Produces：

```ts
export interface WorkspaceRef { kind: 'git'; repo: string; baseSha: string; baseBranch: string; branch: string; path: string }
export interface Workspace {
  ref: WorkspaceRef;
  ensure(): Promise<void>;                       // 工作区不存在时创建
  head(): Promise<string>;
  isClean(): Promise<boolean>;
  resetTo(rev: string): Promise<void>;           // 同时清掉未跟踪文件
  commit(message: string): Promise<string | null>; // 没有改动返回 null，否则返回新的提交号
  diff(): Promise<string>;                       // 相对 baseSha
  diffStat(): Promise<string>;
  deliver(message: string): Promise<{ ok: true } | { ok: false; reason: string }>;  // 合并进仓库当前分支；仓库不干净时 ok:false
  targetLabel(): Promise<string>;                // 卡片上显示的「合并到哪」，git 实现返回仓库当前分支名
}
export function openWorkspace(ref: WorkspaceRef): Workspace;
export async function createGitWorkspace(repoArg: string, runId: string): Promise<WorkspaceRef>;  // 不是仓库、没有提交时抛出和现在相同的中文错误
```

- [ ] **Step 1: 写失败的测试** — 在临时仓库上：`ensure` 后目录存在且在 `gavel/<运行编号>` 分支；写文件后 `commit` 返回提交号、再 `commit` 返回 `null`；`resetTo(baseSha)` 后 `isClean()` 为真且未跟踪文件消失；仓库有未提交改动时 `deliver` 返回 `ok: false`；干净时返回 `ok: true` 且仓库里出现该文件。
- [ ] **Step 2: 跑测试确认失败。**
- [ ] **Step 3: 实现，并把 `stages.ts`、`runs.ts` 里对 `g.*` 的调用换成接口。** `RunState` 暂时保留原字段，用它们拼出 `WorkspaceRef`。
- [ ] **Step 4: `npm test` 全过，两份基线无差异。**
- [ ] **Step 5: Commit** — `M2a-4：工作区接口，git 操作不再散在阶段逻辑里`

---

### Task 5: 运行状态 v2、输入指纹、有效性

**Files:**
- Create: `src/state.ts`、`test/engine/state.test.ts`
- Modify: `src/store.ts`（只导出 `HOME`、`runDir`、`newRunId`，旧类型留到 Task 7 再删）

**Interfaces:**
- Produces：

```ts
export interface Attempt { n: number; key: string; by: string /* 角色名，或 'human' */; status: 'running' | 'done' | 'interrupted'; outputs: Record<string, { file: string; hash: string }>; sessionId?: string; costUsd?: number; startedAt: string; endedAt?: string }
export interface NodeState { attempts: Attempt[]; final?: number; session?: string; feedback?: string; fresh?: boolean; data: Record<string, unknown> }
export interface Decision { at: string; stage: string; action: string; note?: string }
export interface RunV2 {
  v: 2; id: string; params: Record<string, string>; workspace: WorkspaceRef;
  templateId: string; templateHash: string; roles: Record<string, string>;
  nodes: Record<string, NodeState>; loops: Record<string, { iter: number }>;
  done: boolean; costUsd: number; decisions: Decision[];
}
export const templateDirOf = (id: string) => join(runDir(id), 'template');
export const attemptDir = (id: string, stage: string, n: number) => join(runDir(id), 'stages', stage, `a${n}`);
export function inputKey(run: RunV2, t: Template, stageId: string): string | null;   // 有输入尚未定稿时返回 null
export function isValid(run: RunV2, t: Template, stageId: string): boolean;
export function nextStage(run: RunV2, t: Template): StageSpec | null;
export function finalOutput(run: RunV2, stageId: string, name?: string): { file: string; hash: string };
export function beginAttempt(run: RunV2, t: Template, stageId: string, by: string): Attempt;
export function finishAttempt(run: RunV2, stageId: string, n: number, outputs: Record<string, string /* 文件路径 */>, extra?: { sessionId?: string; costUsd?: number }): Promise<void>;
export function finalize(run: RunV2, stageId: string, n: number): void;
export function reopen(run: RunV2, t: Template, stageId: string): void;
export async function saveRun(run: RunV2): Promise<void>;       // 先写临时文件再改名
export async function loadRun(id: string): Promise<RunV2>;   // 读到没有 v: 2 的 state.json 时调用已注册的转换器（Task 7 注册），没有注册则抛「旧版格式」
export function setLegacyConverter(fn: (id: string, old: unknown) => Promise<RunV2>): void;
export async function appendEvent(id: string, ev: { type: 'attempt-start' | 'attempt-end' | 'decision' | 'reopen'; stage: string; [k: string]: unknown }): Promise<void>;  // events.jsonl，自动加 at
export async function lockRun(id: string): Promise<() => Promise<void>>;   // 已被存活进程占用时抛「这次运行正在另一个窗口或终端里进行（进程 N）」
```

运行目录：`runs/<编号>/state.json`（唯一的事实来源）、`events.jsonl`（只追加，给以后的统计用，不用来恢复状态）、`template/`（新建运行时整份拷入）、`stages/<积木编号>/a<N>/`、`lock`。

语义（实现必须满足，测试逐条覆盖）：

- `inputKey` = 下列内容规范化成 JSON 后的 sha256：积木配置（去掉 `name`）、它引用的提示词文本、它用到的角色当前绑定的模型、每个输入的定稿哈希（`params.x` 取文本哈希）、所在各层循环的 `iter`、`feedback ?? ''`。
- `isValid(s)`：`s` 有 `final`，那次尝试的 `key` 等于现在算出的 `inputKey`，并且所有输入积木也有效。
- `nextStage`：`order(t)` 里第一个无效的；全部有效返回 `null`。
- `reopen(s)`：删掉 `s` 的 `final`、`feedback`、`session`，置 `fresh: true`；`s` 所在以及排在它之后的循环 `iter` 归 1；写一条 `reopen` 事件。不动下游的记录，下游靠指纹自己失效。
- `finishAttempt` 把输出文件的 sha256 记进 `outputs`；`changeset` 类型的哈希用提交号。
- `loadRun` 遇到没有 `v: 2` 的 `state.json`：交给转换器，把转换结果存盘后返回。

- [ ] **Step 1: 写失败的单元测试** — 用默认模板和手工构造的 `RunV2`：全空时 `nextStage` 是 `brief`；逐个 `finalize` 后依次推进到 `null`；把 `plan` 的定稿换成一次新的尝试（输出哈希不同）后，`review`、`exec`、`verify`、`merge` 无效而 `brief` 仍有效；`reopen('plan')` 后 `nextStage` 是 `plan` 且 `loops.fix.iter === 1`；`loops.fix.iter` 加 1 后 `exec` 和 `verify` 无效、`review` 仍有效；改 `roles.reviewer` 后只有 `verify` 及其下游无效。
- [ ] **Step 2: 写失败的随机测试**

```ts
test('随机回退与编辑后，有效集合与朴素参照一致（200 组，固定种子）', () => {
  // 操作：推进一步（给 nextStage 造一次尝试并定稿）/ reopen 随机一个已定稿积木 / 给随机一个已定稿积木追加一次 human 尝试并定稿
  // 参照：每个积木一个版本号，定稿时记下各输入当时的版本；「有效」= 已定稿且记下的版本都等于输入现在的版本且输入有效
  // 每步断言 order(t).filter(s => isValid(run, t, s.id)) 与参照相同
});
```

- [ ] **Step 3: 跑测试确认失败。**
- [ ] **Step 4: 实现 `src/state.ts`。**
- [ ] **Step 5: 加锁的测试并实现** — 同一进程连续 `lockRun` 两次，第二次抛错且信息包含「正在另一个窗口或终端里进行」；锁文件里的进程号已不存在时可以接管；释放后可以再锁。
- [ ] **Step 6: `npm test` 全过。**
- [ ] **Step 7: Commit** — `M2a-5：运行状态 v2，按输入指纹判断产出是否有效`

---

### Task 6: 解释器（六种积木处理器 + 驱动循环）

**Files:**
- Create: `src/engine/driver.ts`、`src/engine/card.ts`、`src/engine/kinds/{chat,parallel,judge,execute,verify,deliver}.ts`、`test/engine/golden-v2.test.ts`、`test/engine/driver.test.ts`
- Modify: `src/desk.ts`（`RunState` → `RunV2`，`StageId` → `string`）、`src/runs.ts`（新增 `createRunV2`，旧的保留到 Task 7）

**Interfaces:**
- Consumes: Task 2 的 `Template`、`order`、`loopsOf`、`checkBindings`；Task 3 的 `Pack`、`renderPrompt`；Task 4 的 `Workspace`；Task 5 的全部。
- Produces：

```ts
export interface Ctx {
  run: RunV2; t: Template; pack: Pack; desk: Desk; ws: Workspace;
  agent(stage: StageSpec, label: string, role: string, call: { cwd: string; access: Access; system?: string; prompt: string; schema?: object; resume?: string }): Promise<AgentResult>;  // 负责进度事件、日志文件、累计花费
  input(ref: string, name?: string): Promise<string>;          // 读某个输入的定稿内容
  prompt(ref: string | undefined, fallback: string): string;   // 解析 builtin: 或模板目录下的文件
  nextName(stage: StageSpec): string;                          // 执行顺序里下一块积木的 name，没有则 '完成'
  save(): Promise<void>;
}
export type Outcome =
  | { type: 'final' }
  | { type: 'redo'; feedback?: string; fresh?: boolean }   // 同一块积木再跑一次
  | { type: 'back'; to: string }
  | { type: 'passed'; value: boolean; feedback?: string }  // 仅 verify：循环的退出条件读它
  | { type: 'stop' };                                       // 仅 deliver
export interface KindHandler { produce(ctx: Ctx, stage: StageSpec, a: Attempt): Promise<Record<string, string>>; gate(ctx: Ctx, stage: StageSpec): Promise<Outcome> }
export const handlers: Record<Kind, KindHandler>;
export async function createRunV2(repoArg: string, request: string, templateId: string, roles?: Record<string, string>): Promise<RunV2>;
export async function drive(run: RunV2, desk: Desk): Promise<void>;
```

驱动循环（这是本任务里签名和测试定不下来的部分）：

```
加锁；把状态为 running 的尝试标成 interrupted
循环：
  s = nextStage(run, t)；为空则 run.done = true，结束
  如果 s 没有「key 等于当前 inputKey 且已 done」的尝试：
      a = beginAttempt → handlers[kind].produce → finishAttempt
  o = handlers[kind].gate
  final  → finalize(s)
  redo   → s.feedback = o.feedback；s.fresh = o.fresh；删掉 s.final（指纹含 feedback，自然重跑）
  back   → reopen(o.to)
  passed → finalize(s)；s.data.passed = o.value
           所在最内层循环的 until 为假时：iter += 1，feedback.to 那块积木的 feedback = o.feedback
  stop   → finalize(s)
  每一步之后 save、stateChanged
```

各处理器必须和 `src/stages.ts` 对应方法的行为一致，实现时逐段对照，以下是泛化时需要定下来的点：

- **权限映射**：模板的 `none`、`read`、`write` 直接对应适配器的同名权限；`read+run` 对应适配器的 `write`，由 `verify` 处理器在跑完后检查并还原工作区（和现在复核的做法相同）。`read+run` 只允许用在 `verify` 上，校验时检查。
- **卡片文案**（`card.ts`）：标题和动作由产物类型的 `label`、候选数量、`ctx.nextName` 拼出，默认模板的结果要和 Global Constraints 里那份文案清单逐字一致。`parallel` 的标题是 `拍板：<两|三|四…>份<类型 label>`。
- **parallel**：候选命名 A、B、C…，各自的输出名就是这个字母。两个候选时动作和现在相同（否掉一份后直接进入下一步）；三个及以上时每个候选一个「否掉 X」，否掉后回到同一张卡，至少保留一份。被否掉的记在 `data.rejected`，它们不计入定稿输出（所以下游指纹会变）。
- **judge**：只剩一份候选时跳过比较，文案同现在；匿名名字用甲、乙、丙…，随机排列，映射记在 `data.map`；「推翻评审：直接用方案 X 原文」每个候选一个。
- **execute**：有 `feedback` 且没有 `fresh` 时续接 `session`，用 `fix` 提示词；否则 `ws.resetTo(baseSha)`、不续接、用 `prompt`。每次尝试结束 `ws.commit`，输出 `changeset`（哈希 = 提交号）和执行日志。「附意见继续改」→ `redo` 带 `feedback`；「推倒重来」→ `redo` 带 `fresh: true`。
- **verify**：运行前记下 `ws.head()`，跑完工作区不干净或提交号变了就还原并警告。「接受」→ `passed: true`；「打回」→ `passed: false` 带拼好的问题清单（格式同现在）。不在循环里的 `verify` 没有「打回」动作。到达循环 `max` 后动作文案加「（已循环 N 轮）」，仍然允许继续，和现在一致。
- **deliver**：卡片同现在的 `finish()`；`requires` 里的 `passed` 不为真时不出「合并」动作，只出「先不合并」。合并失败（仓库不干净）时提示并 `stop`。

- [ ] **Step 1: 写失败的基线对照测试** — `golden-v2.test.ts` 用 `createRunV2(repo, request, 'default')` + 新的 `drive`，脚本和假模型响应与 Task 1 完全相同，断言卡片序列（标题、动作文案、产出的 `kind` 和 `label`、`issues`）和模型调用序列（`agent`、`access`、`system`、`prompt`、是否 `resume`）与 `default-happy.json`、`default-detours.json` 相同。`normalize` 增加规则抹平「经批准的行为变化」第 1、3、4 条带来的路径和决策归属差异，除此之外不许有差异。
- [ ] **Step 2: 跑测试确认失败。**
- [ ] **Step 3: 实现 `Ctx`、`card.ts`、六个处理器、`drive`、`createRunV2`。** `createRunV2` 的顺序：读模板并校验 → `checkBindings`（有 `errors` 就抛）→ 创建工作区引用 → 拷贝模板到运行目录 → 写状态。前两步失败时磁盘上不留任何东西。
- [ ] **Step 4: 跑基线对照，直到两份都通过。**
- [ ] **Step 5: 写「不改代码只换模板」的测试并确认通过**

```ts
test('小改动模板：主笔 → 复核 → 合并', …);         // 卡片标题依次包含 主笔产出、复核结论、合并到仓库；模型调用恰好 2 次
test('三规划者、跳过创意', …);                      // 第一张卡标题 '拍板：三份方案'，三次规划调用的 prompt 相同且互不包含彼此的输出；否掉 B 后评审提示词里只有两份候选
test('三规划者：评审提示词里不出现 claude、codex 和 A/B/C 署名', …);
```

这三个测试如果需要改 `src/engine/` 下的代码才能过，说明泛化没做对，回到 Step 3。

- [ ] **Step 6: 写回退与作废的端到端测试** — 默认模板跑到复核卡，回退到 `plan`：断言主笔那次新调用不带 `resume`、工作区先被还原到基线、`events.jsonl` 里有一条 `reopen`。
- [ ] **Step 7: Review Focus 第 1、3 条的测试并实现**

```ts
test('主笔运行中被打断后续跑', …);   // 假模型在主笔调用时写入文件后抛错；重新 loadRun + drive：那次尝试 status 为 interrupted，新尝试开始前工作区是干净的，最终走完
test('把简报编辑成空文件', …);       // 方向简报→e（write ''）：notices 里有一条 warn 含「内容为空」，定稿仍是编辑前的版本，卡片再次出现
```

- [ ] **Step 8: `npm test`、`npm run typecheck` 全过。**
- [ ] **Step 9: Commit** — `M2a-6：解释器，默认五步由模板驱动且行为与基线一致`

---

### Task 7: 命令行切到新引擎，删除旧引擎

**Files:**
- Modify: `src/cli.ts`、`src/runs.ts`、`src/store.ts`、`src/settings.ts`、`src/ui.ts`、`src/terminal-desk.ts`、`src/view.ts`、`README.md`
- Delete: `src/stages.ts`、`src/prompts.ts`、`test/engine/golden-default.test.ts`
- Test: `test/engine/cli.test.ts`

**Interfaces:**
- Produces：
  - `gavel run [--template <编号>] [--role <角色>=<模型>]... <仓库路径> "需求"`（模板默认 `default`）；`gavel templates`（列出编号、名字、来源）；`gavel resume`、`gavel list` 行为不变。
  - `src/legacy.ts`：`convertLegacy(id: string, old: unknown): Promise<RunV2>`，在命令行和桌面版启动时用 `setLegacyConverter` 注册。规则：
    - 模板固定为 `default`，拷进运行目录；角色按下面 `defaultAgents` 的同一张对应表从旧的 `agents` 转。
    - 原 `state.json` 先另存为 `state.v1.json`；旧的阶段目录（`1-brief/` 等）原样保留不删。
    - 按执行顺序处理每个阶段：旧目录里有 `.done` 的，把产出文件拷进 `stages/<编号>/a1/`，记一次 `done` 的尝试并定稿，`key` 用当时算出的 `inputKey`（所以转换后它们都是有效的）；没有 `.done` 的保持未开始，续跑时从这一步重来，和旧引擎的续跑行为一致。
    - 状态对应：`briefSession → nodes.brief.session`（连同 `chat.md`）；`planRejected → nodes.plan.data.rejected`；`reviewMap → nodes.review.data.map`；`execSession → nodes.exec.session`；`fixIssues → nodes.exec.feedback`；`verifyAttempt → loops.fix.iter`（至少为 1）；`decisions`、`costUsd` 原样带过来；旧的 `stage === 'done'` 时 `merge` 也记为定稿、`done: true`。
    - 转换中途出错：不写新的 `state.json`，原文件不动，报错里带运行编号。
  - `createRun` 即原 `createRunV2`（改名），`RunState` 类型删除，全仓库改用 `RunV2`。
  - `Settings.defaultRoles?: Record<string /* 模板编号 */, Record<string, string>>` 取代 `defaultAgents`；读到旧的 `defaultAgents` 时按 `brief→ideator、planA→planner_a、planB→planner_b、review→judge、exec→author、verify→reviewer` 转成 `default` 模板的默认角色。
  - `src/view.ts`：`RunView` 增加 `stages: { id: string; name: string; desc: string; status: 'pending' | 'running' | 'awaiting' | 'final' | 'stale' }[]`、`current: string | 'done'`、`roles: Record<string, string>`、`legacy?: true`；`stageArtifacts(id: string, stage: string)`。`desc` 由积木类型和角色数生成（如「2 个模型」「我 + 1 个模型」），`stale` 指有过定稿但现在无效。

- [ ] **Step 1: 写失败的测试**

```ts
test('gavel run --template quick 走完', …);                         // 子进程 + 假模型 + 标准输入喂答案，退出码 0
test('gavel run --template 不存在 → 报错且不留运行目录和工作区', …);
test('模板校验不过 → 报错带行号，不留运行目录和工作区', …);          // 把坏夹具拷进 GAVEL_HOME/templates
test('--role reviewer=claude 且主笔也是 claude → 给出警告但照常开始', …);
test('旧版运行停在简报卡：转换后续跑到完成', …);      // 剩余卡片序列与 default-happy 基线的后半段相同
test('旧版运行停在复核卡（已打回过一轮）：转换后打回，主笔调用带 resume', …);
test('旧版已完成的运行：转换后 done 为真，六个积木都有效，state.v1.json 存在', …);
test('旧版 state.json 损坏：报错带运行编号，原文件不变', …);
```

旧版夹具从哪来：在 Step 3 删除旧引擎**之前**，用 Task 1 的假模型和脚本拍板台让旧引擎分别跑到这三个位置，把整个运行目录存成 `test/fixtures/legacy/{at-brief,at-verify,done}/`（工作区路径在测试里重定位到临时仓库）。

- [ ] **Step 2: 跑测试确认失败。**
- [ ] **Step 3: 先生成旧版夹具，再实现 `src/legacy.ts`；然后改命令行、设置、终端拍板台；删除 `stages.ts`、`prompts.ts` 和旧基线测试；`pack.test.ts` 里对 `P.*` 的逐字节对照改成对固定文本快照的对照（先在删除前把快照生成出来）。**
- [ ] **Step 4: `npm test`、`npm run typecheck` 全过；`grep -rn "stages.ts\|prompts.ts\|RunState\|StageId" src electron renderer` 无结果。**
- [ ] **Step 5: 更新 README**：新的命令行用法、模板放在哪、怎么检查模板、旧版运行怎么办。
- [ ] **Step 6: Commit** — `M2a-7：命令行切到模板引擎，删除写死的五阶段实现`

---

### Task 8: 桌面版接上模板

**Files:**
- Modify: `electron/run-manager.ts`、`electron/main.ts`、`electron/preload.ts`、`renderer/src/api.ts`、`renderer/src/components/{Pipeline,Sidebar,NewRun,RunPage,CardPanel,ArtifactView}.tsx`、`test/gui-*.mjs`、`electron.vite.config.ts`
- Create: `test/make-fixtures.ts`

**Interfaces:**
- Consumes: Task 7 的 `RunView`、`listTemplates`、`createRun`。
- Produces：IPC `templates:list`、`runs:create(repo, request, templateId, roles)`；`test/make-fixtures.ts <目录>` 用假模型在给定 `GAVEL_HOME` 下造出三个运行：停在简报卡、停在复核卡、已完成。

界面改动只到「由数据驱动」为止，不做泳道和循环框（那是 M2c）：

- `Pipeline`、`Sidebar`、`RunPage` 用 `run.stages` 渲染，序号按位置生成；删除 `api.ts` 里的 `STAGES`、`STAGE_NAMES`、`STAGE_DESC`。
- `NewRun`：最上面一个模板下拉（显示名字和描述）；下面的模型选择按所选模板的 `roles` 生成；约束不满足时，`prefer` 显示现有的那种提示文字，`require` 禁用「开始」并说明原因（内置模板里没有 `require`，这条给自定义模板用）。
- `run-manager.stageArtifacts` 改为读该积木定稿尝试的输出，按产物类型的 `view` 映射成卡片上的产出；对话积木额外带对话记录。
- 候选超过两份时，`compare` 布局退化成标签页切换。
- 旧版运行不需要特殊界面：读取时已被转换，和新运行走同一套显示。某个运行转换失败时，侧栏那一行显示「无法读取」和错误原因，不影响其他运行。
- `electron/main.ts` 在加载引擎前设 `process.env.GAVEL_ROOT = app.getAppPath()`；构建配置保证 `templates/` 和 `src/packs/code/prompts/` 在打包产物里按原相对路径可读。

- [ ] **Step 1: 写 `test/make-fixtures.ts`，并把四个不调模型的界面测试改成先用它造数据。** 断言沿用原有的，另加：`gui-smoke` 断言新建运行页的模板下拉里有「默认五步」和「小改动」两项；`gui-history` 断言已完成运行的六个阶段名都显示。
- [ ] **Step 2: 问过用户后跑四个界面测试，确认因界面未改而失败。**
- [ ] **Step 3: 实现上面的界面和主进程改动。**
- [ ] **Step 4: `npm run typecheck` 通过；问过用户后跑四个界面测试，全部通过，窗口正常关闭（不用 `pkill`）。**
- [ ] **Step 5: 加一个界面测试 `test/gui-quick.mjs`**：假模型下选「小改动」模板，从新建到「已完成」点完全程。
- [ ] **Step 6: Review Focus 第 5 条** — `npm run build` 后用 `npm start` 的方式启动跑 `gui-smoke`，模板下拉不为空。
- [ ] **Step 7: 问过用户后，用真实模型跑一次 `test/gui-e2e.mjs`**（约 10 分钟，消耗订阅额度），输出 `E2E OK`。
- [ ] **Step 8: Commit** — `M2a-8：桌面版按模板显示阶段和角色，可选择模板`

---

## 不在本计划内

`run` 积木、`gate` 的另外两档、预算、接口适配器、拍板卡对用户匿名、推翻时记原因标签（以上是 M2b）；泳道视图、模板编辑器（M2c）；待办；文档领域包。数据结构已经为它们留了位置：`NodeState.data`、`events.jsonl`、`Pack`、`Workspace`。

---

## 执行记录（2026-12-12）

和计划不一样的地方：

- **旧引擎没有先改成走工作区接口**（Task 4 Step 3）。那段代码马上要删，改它是白费功夫；工作区接口由新引擎对照基线来验证。
- **旧引擎的删除从 Task 7 挪到了 Task 8**。桌面版也依赖旧类型，两处一起换才能保证每次提交都通过类型检查。
- **输入指纹里不含内置提示词的正文**。否则升级应用后，进行中的运行会全部失效重跑。
- **回退会让目标之后的积木全部重跑**，不只是受影响的下游。假模型暴露出一个情况：重跑出来的内容和上次一模一样时，下游会被当成仍然有效；这和「这一步之后的产出会作废」的承诺不符。
- **「推翻评审」的按键从 `a` / `bb` 改成 `ua` / `ub`**，候选多于两份时才不会和别的按键撞。界面上的文字没变。
- **角色多了一个可选的 `label`**，新建运行页显示「主笔」「复核」而不是 `author`、`reviewer`。
- **同一秒内新建两次运行会共用一个目录**，这是旧代码就有的问题，顺手修了（编号加序号）。
- **并行的模型调用同时存盘会互相踩**，新引擎第一次跑就撞上了，改成排队写。

没做的：Task 8 里要打开应用窗口的界面测试，以及用真实模型的端到端测试，等用户同意后再跑。

### 独立审查后的修复

审查者（独立会话，只读）在默认五步和小改动的主流程上没找到状态不一致的问题，报了十处健壮性和自定义模板方面的缺陷，都已修并补了测试，除非另注：

1. 某次运行的模板副本读不了时，桌面版起不来、`gavel list` 整个失败 → 这样的运行单独标「无法读取」；新建时先拷模板再存状态。
2. 模板里有两块 `execute` 时后一块会抹掉前一块的提交 → 校验里先限制只能一块。
3. `verify` 写 `access: read` 时在原仓库里跑、看不到改动 → 复核一律在工作区里看。
4. 对话积木不在第一块时，上游重做后模型看不到新输入 → 内容变了就把新的发过去。（没有补测试）
5. 提示词里用了这块积木没有的变量，要到运行时才报错且救不回来 → 加载模板时就检查。
6. 命令行里修改意见留空、或没有问题就打回，主笔会回到基线从头重写（旧引擎就有）→ 空的不算数，给出提示。
7. 复核开始前不对齐工作区，上次被打断留下的文件或提交会混进来 → 先对齐到要复核的那个版本。
8. 运行锁在正常退出、Ctrl-C 时不释放 → 进程退出时删掉。被强杀时仍靠进程号判断。
9. 旧版转换没带上「附意见重出」的意见；回退过的旧运行轮次多算 → 都已修。
10. 记住的角色里有模板已经没有的，会挡住命令行新建；事件日志里花费恒为 0 → 都已修。

另外按「存疑」里的两条收紧了校验：只有 `execute` 能产出改动集；参数目前只支持 `request`。

没处理的：并行积木里一个模型失败时，另一个调用仍在后台跑完（没验证实际后果）；`until` 目前只校验、实际由 `feedback.from` 决定打回，单复核的模板下等价。
