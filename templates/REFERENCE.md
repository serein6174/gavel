# 流程模板写法参考

一份流程模板就是一个目录，里面一个 `template.yaml`，需要的话再放几份自己写的提示词文件。放到 `~/.gavel/templates/<编号>/` 就能在桌面版和命令行里用。编号只能用小写字母、数字和 `-`。

桌面版的「流程模板」页可以边写边检查；命令行用 `gavel template check <目录>`。写错了会指出第几行、错在哪。

## 整体结构

```yaml
gavel: 1                 # 格式版本，固定写 1
domain: code             # 领域：code 写代码（默认，可不写）；docs 写文档
name: 我的流程            # 显示的名字
description: 一句话说明   # 可选

params:                  # 运行参数。request（需求）是固定有的
  request: { type: text, label: 需求 }
  test_command: { type: text, label: 测试命令, default: "npm test" }

roles:                   # 角色。具体用哪个模型在新建运行时选，这里只写默认值
  author:   { default: claude, label: 主笔 }
  reviewer: { default: codex, label: 复核 }
  fixer:    { default: "", label: 换人修复, optional: true }   # 可选角色：default 写空字符串

constraints:             # 可选：要求某几个角色用不同的模型或厂商
  - { differ: [author, reviewer], by: model, level: prefer, message: 复核与主笔是同一个模型 }

limits:                  # 可选：花费上限（美元），到了会停下来问
  budget_usd: 5

stages:                  # 步骤，按顺序执行；可以用 loop 包住几步
  - …
```

- `params`：每个参数写 `{ type: text, label: 显示名, default: 默认值 }`。默认值要加引号写成文字。命令里用 `${params.名字}` 引用，步骤的 `inputs` 里用 `params.名字` 引用。
- `roles`：每个角色写 `{ default: 默认模型, label: 显示名 }`。默认模型写 `claude`、`codex`、`gemini`，或者设置里登记的 API 模型名。`optional: true` 表示可以不启用。
- `constraints`：`by` 写 `model`（不同模型）或 `vendor`（不同厂商）；`level` 写 `require`（不满足不能开始）或 `prefer`（只提醒）。

## 每一步都有的字段

```yaml
- id: exec               # 编号：小写字母、数字、-，整份模板里不能重复
  name: 主笔              # 显示的名字
  kind: execute          # 类型，见下表
  role: author           # 谁来做（parallel、judge 写 roles 列表；run、deliver 不写）
  access: write          # 权限，每种类型允许的值见下表
  inputs: [brief, plan]  # 输入：前面步骤的编号，或 params.参数名。只能引用排在前面的步骤
  system: builtin:execute-system   # 系统提示词
  prompt: builtin:execute          # 任务提示词
  output: { type: changeset }      # 产出的类型，见下表
  gate: always           # 什么时候等你确认：always 每次；on-issue 出状况才叫你；auto 不叫你
```

提示词写 `builtin:<名字>` 用自带的，或者写模板目录里的文件名（如 `my-review.md`）用自己的。自己写的提示词里可以用：

- `{{inputs}}`：全部输入，每份带标题
- `{{input1}}`、`{{input2}}`…：单份输入的正文；`{{input1.label}}` 是它的标题
- 修复提示词（`fix`）里的 `{{feedback}}`：要修的问题
- 复核提示词里的 `{{base}}`（改动的起点版本）和 `{{files}}`（改过的文档原文）
- `{{#名字}}…{{/名字}}`：这项内容为空时整段去掉

`gate` 写 `auto` 也不是完全不叫你：自动打回到了循环上限、花费到了预算、出错时都会叫你。合并（deliver）永远要你确认。

## 步骤类型

| 类型 | 做什么 | 角色 | access | 必填的提示词 | 产出类型 |
|---|---|---|---|---|---|
| `chat` | 和你对话，最后整理成一份简报 | `role` | `read` 或 `none` | `system`、`finalize` | 通常是 `brief` |
| `parallel` | 几个模型各出一份 | `roles`（至少 2 个） | `read` 或 `none` | `prompt` | 如 `plan`、`outline` |
| `judge` | 匿名比较 parallel 的几份，合并成一份定稿 | `roles`（目前只能 1 个） | `read` 或 `none` | `prompt` | 和被比较的那步相同 |
| `split` | 把需求拆成几条任务（只能用在写代码） | `role` | `read` 或 `none` | `prompt` | `tasks` |
| `execute` | 在工作区里动手改 | `role` | `write` | `prompt`、`fix` | `changeset` |
| `verify` | 逐项复核改动，给出通过与否 | `role` | `read`，或 `read+run`（可以跑测试） | `prompt` | `findings` |
| `run` | 在工作区里执行一条命令（跑测试、检查） | 不写 | 不写 | 不写 | `check` |
| `deliver` | 合并进仓库 / 放回文件夹 | 不写 | 不写 | 不写 | 不写 |

各类型自己的字段：

- `parallel`：`blind: false` 关掉匿名（默认拍板时不告诉你哪份是哪个模型出的）。
- `judge`：`candidates: <parallel 那一步的编号>`、`mode: merge`、`anonymize: true`。
- `execute`：
  - 一份模板里只能有一个 execute。
  - 拆分并行：写 `split: <split 那一步的编号>`、`task_review: <每条任务由哪个角色复核>`，可选 `parallel: 3`（同时做几条，1 到 8）。
- `verify`、`run`：`inputs` 里必须有 execute 那一步。
- `run`：`command` 要执行的命令（可以用 `${params.名字}`）；`timeout_sec` 超时秒数，默认 600。
- `deliver`：
  - `inputs` 恰好是 execute 那一步。
  - `action` 写代码时写 `merge`，写文档时写 `export`。
  - 可选 `requires: [verify.passed]`：这几步没通过时提醒你。
  - 只能放在最后，不能放在循环里，`gate` 只能写 `always`。

## 循环

```yaml
- loop: fix              # 循环编号
  name: 主笔与复核
  max: 3                 # 最多几轮，到了会叫你
  until: verify.passed   # 退出条件：verify 或 run 步骤通过；多个用 and 连接
  feedback: { from: [verify], to: exec, escalate: fixer }
  on_max: gate
  stages:
    - …                  # 循环里的步骤
```

- `feedback.from`：没通过时，从哪几步（verify 或 run）拿问题清单。
- `feedback.to`：交给哪一步（必须是 execute）带着问题再改一轮。
- `feedback.escalate`：可选。同一项连续两轮没修好时，换这个角色的模型来修。
- `until`、`from`、`to` 引用的步骤都必须在这个循环里面。

## 产出类型和自带提示词

写代码（`domain: code`，默认）：

- 产出类型：`text` 需求、`brief` 方向简报、`plan` 方案、`tasks` 任务清单、`changeset` 代码改动、`check` 检查结果、`findings` 复核报告
- 提示词：`brief-system`、`brief-finalize`、`plan-system`、`plan`、`judge-system`、`judge-merge`、`split-system`、`split`、`execute-system`、`execute`、`execute-from-request`、`fix`、`verify-system`、`verify`、`verify-from-request`

写文档（`domain: docs`）：

- 产出类型：`text` 需求、`brief` 写作简报、`outline` 大纲、`changeset` 文档改动、`check` 检查结果、`findings` 复核报告
- 提示词：`brief-system`、`brief-finalize`、`outline-system`、`outline`、`judge-system`、`judge-merge`、`write-system`、`write`、`write-from-request`、`fix`、`verify-system`、`verify`、`verify-from-request`

`*-from-request` 是没有简报和方案、直接按需求做时用的版本（输入只有 `params.request`）。

## 例子

最短的流程：主笔改、复核、合并（自带的 `quick`）：

```yaml
gavel: 1
name: 小改动
params:
  request: { type: text, label: 需求 }
roles:
  author:   { default: claude, label: 主笔 }
  reviewer: { default: codex, label: 复核 }
stages:
  - loop: fix
    name: 主笔与复核
    max: 3
    until: verify.passed
    feedback: { from: [verify], to: exec }
    on_max: gate
    stages:
      - { id: exec, name: 主笔, kind: execute, role: author, access: write, inputs: [params.request],
          system: builtin:execute-system, prompt: builtin:execute-from-request, fix: builtin:fix, output: { type: changeset }, gate: always }
      - { id: verify, name: 复核, kind: verify, role: reviewer, access: read+run, inputs: [params.request, exec],
          system: builtin:verify-system, prompt: builtin:verify-from-request, output: { type: findings }, gate: always }
  - { id: merge, name: 合并, kind: deliver, inputs: [exec], action: merge, gate: always }
```

更多例子看自带的模板：`default`（完整五步）、`tested`（自动档 + 跑测试）、`split`（拆分并行）、`doc`（写文档）。

## 需要知道的

- 模板里的命令会在你的机器上执行。每个仓库里每条命令第一次跑之前会问你；用别人给的模板时，看清楚命令再允许。
- 和自带模板同编号的自己的模板会盖过自带的。
- 每次运行开始时会把模板拷进运行目录，之后再改模板不影响进行中的运行。
