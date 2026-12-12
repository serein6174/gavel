# Gavel

多模型协作编程工作流：模型互相比较、交叉审查，你来拍板。设计见 [docs/产品设计.md](docs/产品设计.md)。

有两种用法，共用 `~/.gavel/` 里的数据（命令行开的运行可以在桌面版里接着拍板，反过来也一样）。

## 桌面版

```sh
npm i
npm run dev      # 开发模式启动
npm run build    # 构建到 out/
```

第一次打开先去「设置」点「检测命令」。如果 claude 报未登录，在 `CLAUDE_CONFIG_DIR` 里填 claude 登录信息所在的目录。

## 命令行

```sh
npm i
./bin/gavel run <仓库路径> "需求"                      # 新建一次运行，用默认五步
./bin/gavel run --template quick <仓库路径> "需求"     # 换一个流程
./bin/gavel run --role reviewer=claude <仓库路径> "需求"  # 指定某个角色用哪个模型
./bin/gavel resume                                    # 中断后从当前阶段继续
./bin/gavel list
./bin/gavel templates                                 # 有哪些流程可用
```

前提：本机已登录 `claude` 和 `codex` 命令行，Node ≥ 24（直接运行 .ts）。

运行数据在 `~/.gavel/`（可用 `GAVEL_HOME` 覆盖；改名前已有 `~/.paiban/` 且还没有 `~/.gavel/` 时，继续用旧目录）。

## 流程模板

流程由模板决定：有哪些步骤、每步谁来做、哪里循环。自带两份：

| 编号 | 名字 | 步骤 |
|---|---|---|
| `default` | 默认五步 | 创意 → 规划（两个模型）→ 评审 → 主笔 → 复核 → 合并 |
| `quick` | 小改动 | 主笔 → 复核 → 合并 |
| `tested` | 写到测试通过 | 主笔 → 跑测试（不过自动打回）→ 复核 → 合并 |

桌面版左下角的「流程模板」页可以看每份模板的流程图和文本：自带的只读，点「复制一份」得到自己的，改的时候边写边检查，写错了会指出第几行。也可以直接动文件：

想要自己的流程，把一份模板放到 `~/.gavel/templates/<编号>/template.yaml`，它就会出现在 `gavel templates` 和桌面版的「流程」下拉里。最省事的做法是拷一份自带的来改：

```sh
mkdir -p ~/.gavel/templates/mine
cp templates/default/template.yaml ~/.gavel/templates/mine/
./bin/gavel template check ~/.gavel/templates/mine    # 写错了会指出第几行、错在哪
```

模板里能写什么：

- **步骤的类型**：`chat` 对话、`parallel` 几个模型各出一份、`judge` 匿名比较合并、`execute` 在工作区里改代码、`verify` 逐项复核、`run` 执行一条命令（跑测试、检查）、`deliver` 合并。
- **什么时候叫你**：每一步的 `gate` 写 `always`（每次都等你拍板）、`on-issue`（出状况才叫你，卡片上会写明原因）或 `auto`（不叫你）。自动打回到了循环上限、花费到了预算、出错时，哪一档都会叫你。合并永远要你拍板。
- **角色**：模板只写角色（如 `author`、`reviewer`），具体用哪个模型在新建运行时选。`constraints` 可以要求某几个角色用不同的模型。
- **循环**：把几步包进 `loop`，复核不通过或命令没过，就带着问题回到执行那一步。
- **参数和预算**：`params` 里除了需求还可以有别的参数（比如测试命令），命令里用 `${params.名字}` 引用；`limits: { budget_usd: 5 }` 是花费上限。新建运行时都可以改（命令行是 `--param 名字=值`、`--budget 5`）。
- **提示词**：用自带的（`builtin:plan` 等，见 `src/packs/code/prompts/`），或者在模板目录里放自己的文件。

和模板同名的编号会盖过自带的。每次运行开始时会把模板拷进运行目录，之后再改模板不影响进行中的运行。

格式的设计取舍见 [docs/流程自定义设计.md](docs/流程自定义设计.md)；`templates/tested/template.yaml` 是一份用到了自动档和跑命令的完整例子。

几件需要知道的事：

- **模板里的命令会在你的机器上直接执行。** 每个仓库里每条命令第一次跑之前会问你，可以选「以后不再问」「只这一次」或「不执行」。用别人给的模板时，看清楚命令再点允许。
- **几个模型各出一份的步骤，拍板时不告诉你哪份是谁出的**，定下来之后才揭晓。这样以后统计「哪个模型的方案被采纳得多」才不受印象影响。不想要可以在那一步写 `blind: false`。
- **推翻评审、否掉方案、忽略复核意见时，可以顺手点一个原因**（也可以不点）。原因和每次拍板都记在运行目录的 `events.jsonl` 里，留给以后的统计用。
- **命令是在一个新建的工作区里跑的，里面没有装过依赖。** 测试要先装依赖的项目，把测试命令写成 `npm ci && npm test` 这样。命令找不到、没权限、超时会直接叫你，不会打回给模型去「修」。
- **花费只统计得到 claude 命令行和写了价格的接口模型**，codex 命令行的不在内，所以预算上限是个下限估计。

## 走接口的模型

除了 claude 和 codex 两个命令行，还可以登记兼容 OpenAI 格式的接口模型（DeepSeek、各家聚合接口等）。在 `~/.gavel/settings.json` 里加：

```json
{
  "apiModels": [
    { "name": "deepseek", "baseUrl": "https://api.deepseek.com/v1", "model": "deepseek-chat", "keyEnv": "DEEPSEEK_API_KEY", "priceIn": 1, "priceOut": 2 }
  ]
}
```

- `keyEnv` 是存放密钥的环境变量名，密钥本身不写进设置文件。
- `priceIn`、`priceOut` 是每百万 token 的美元价格，例子里的 1 和 2 只是占位，按你那家的实际价格填；不写就不统计这个模型的花费。
- 登记之后，新建运行时就能把它选给某个角色。

接口模型没有工具，读不了仓库也改不了文件，所以只能用在评审、规划、对话这类步骤上（它只根据给它的内容判断），不能当主笔和复核。设置页里目前还没有登记接口模型的界面，要手改这个文件。

## 旧版本留下的运行

升级前开始的运行，第一次被读到时会自动转换成新格式，之后照常继续和查看。原来的状态文件另存为 `state.v1.json`，旧的阶段目录不会被删。

## 测试

```sh
npm test            # 引擎测试：用假模型，几秒跑完，不消耗额度
npm run typecheck
```

界面测试在 `test/gui-*.mjs`，每个文件开头写了用法。除 `gui-e2e.mjs`（真实调用模型，约 10 分钟）外都不调模型，数据用 `node test/make-fixtures.ts <目录>` 生成。
