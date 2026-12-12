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
./bin/gavel run <仓库路径> "需求"   # 新建一次运行
./bin/gavel resume                 # 中断后从当前阶段继续
./bin/gavel list
```

前提：本机已登录 `claude` 和 `codex` 命令行，Node ≥ 24（直接运行 .ts）。

默认分工：创意、规划 A、评审、主笔用 claude；规划 B、复核用 codex。运行数据在 `~/.gavel/`（可用 `GAVEL_HOME` 覆盖；改名前已有 `~/.paiban/` 且还没有 `~/.gavel/` 时，继续用旧目录）。
