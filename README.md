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

想要自己的流程，把一份模板放到 `~/.gavel/templates/<编号>/template.yaml`，它就会出现在 `gavel templates` 和桌面版的「流程」下拉里。最省事的做法是拷一份自带的来改：

```sh
mkdir -p ~/.gavel/templates/mine
cp templates/default/template.yaml ~/.gavel/templates/mine/
./bin/gavel template check ~/.gavel/templates/mine    # 写错了会指出第几行、错在哪
```

模板里能写什么：

- **步骤的类型**：`chat` 对话、`parallel` 几个模型各出一份、`judge` 匿名比较合并、`execute` 在工作区里改代码、`verify` 逐项复核、`deliver` 合并。
- **角色**：模板只写角色（如 `author`、`reviewer`），具体用哪个模型在新建运行时选。`constraints` 可以要求某几个角色用不同的模型。
- **循环**：把几步包进 `loop`，复核不通过就带着问题清单回到执行那一步。
- **提示词**：用自带的（`builtin:plan` 等，见 `src/packs/code/prompts/`），或者在模板目录里放自己的文件。

和模板同名的编号会盖过自带的。每次运行开始时会把模板拷进运行目录，之后再改模板不影响进行中的运行。

格式的完整说明和设计取舍见 [docs/流程自定义设计.md](docs/流程自定义设计.md)。目前每一步都要你拍板；自动通过、跑测试命令、预算上限还没做。

## 旧版本留下的运行

升级前开始的运行，第一次被读到时会自动转换成新格式，之后照常继续和查看。原来的状态文件另存为 `state.v1.json`，旧的阶段目录不会被删。

## 测试

```sh
npm test            # 引擎测试：用假模型，几秒跑完，不消耗额度
npm run typecheck
```

界面测试在 `test/gui-*.mjs`，每个文件开头写了用法。除 `gui-e2e.mjs`（真实调用模型，约 10 分钟）外都不调模型，数据用 `node test/make-fixtures.ts <目录>` 生成。
