# 拍板（paiban）

多模型协作编程工作流：模型互相比较、交叉审查，你来拍板。设计见 [docs/产品设计.md](docs/产品设计.md)。

当前是 M0：命令行引擎，拍板在终端里完成。

```sh
npm i
./bin/paiban run <仓库路径> "需求"   # 新建一次运行
./bin/paiban resume                 # 中断后从当前阶段继续
./bin/paiban list
```

前提：本机已登录 `claude` 和 `codex` 命令行，Node ≥ 24（直接运行 .ts）。

默认分工：创意、规划 A、评审、主笔用 claude；规划 B、复核用 codex。运行数据在 `~/.paiban/`（可用 `PAIBAN_HOME` 覆盖）。
