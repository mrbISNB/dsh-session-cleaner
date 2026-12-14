# @mrbisnb/dsh-session-cleaner

[English](README.md) | 中文

给 DeepSeek Harness 用的会话管理面板。它列出**磁盘上全部会话**——包括侧边栏从来不显示的那些：已归档会话、子会话、任务板 / 任务 / 运行 / 审查类会话——并支持查看详情、打开、导出和删除。

删除是可恢复的：会话先进入 `~/.dsh/session-trash`，能在插件自己的回收站页签里恢复；只有手动输入 `DELETE` 才会永久删除。

[Release v1.1.0](https://github.com/mrbISNB/dsh-session-cleaner/releases/tag/v1.1.0) · [插件市场条目](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/21847) · MIT

## 它加什么

- 侧边栏新增一条 **🧹 会话管理**（order 60），点开是全宽面板。
- **统计**：会话总数、当前显示数、占用空间、工作区数、已归档数，以及按会话类型（对话 / 子会话 / 任务板 / 任务 / 审查）的占用分布条。
- **搜索**同时匹配标题、工作区和会话 ID；四个筛选：工作区、类型、归档状态、最近活跃时间（7 / 30 / 90 天、更早）。点表头可按标题、工作区、类型、大小、最近活跃排序。
- **详情抽屉**：先是一段精简的内容预览（最多 24 行，用户提问 / 助手回复 / 工具调用各一行，过长自动截断；连续的工具调用会收成「…另有 N 次」，注入的 system-reminder / 记忆快照等脚手架会被跳过；代码不显示——代码块收成「（代码已省略）」，但块里的报错会留下，工具报错单独成行 `工具名 报错：…`），再是事件数量、前三条用户提问、用到的模型、调用过的工具。
- **行操作**：打开会话、打开所在文件夹、导出当前视图为 CSV、复制所选清单。
- **回收站页签**：按批次列出已删除的会话，可恢复、可永久删除、可清空。永久删除需要输入 `DELETE`，大小写敏感。
- 列表底部常驻一行**兼容状态**：数据目录、会话根数量、索引形态、zstd 是否可用、扫到的文件格式、有多少标题读不出。

## 兼容范围

宿主端先探测再适配，不假设环境，因此同一份包能跑在旧版和新版 Harness 上：

| 面 | 兼容的形态 |
| --- | --- |
| DSH 版本 | `0.2.0-rc.2` … `0.2.2-rc.5` 与 `0.3.0-rc.1`；`engines.dsh` 声明为 `>=0.2.0-rc.1 <0.4.0-0`，并在 `dsh.compatibility.dshReleases` 里逐个列出 |
| 数据根 | `DSH_HOME`、`~/.dsh`、`%APPDATA%\@deepseek-ai\dsh-desktop\sessions`、`.dsh\storages\sessions`，存在几个扫几个 |
| 工作区索引 | `storages\workspace.json`、`workspace.json`、`storages\workspaces.json` |
| 索引结构 | v2（`unit/global/tables.workspaces`）、数组、扁平映射三种；写回时保持读到的形态，不擅自升级，0.3 新增的 `initialized` / `defaultWorkspaceId` / `workspaceIds` / `pendingMutation` 原样保留 |
| 项目目录 | 会话根下的任意一层目录都算：`--<cwd>--`（0.3 由工作目录推导）、`_no-cwd`（0.3 里没有 cwd 的会话）、以及旧版按标题命名的目录；`--E-dsh-work--` 会显示成 `E:\dsh\work` |
| 会话文件 | `session.v1…v5.jsonl.zstd`、`session.jsonl.zstd`、`session.v*.jsonl.gz`、`session.jsonl.gz`、`session.v*.json`、`session.v*.jsonl`、`session.jsonl`；版本号是读出来的而不是假设的，将来出 `v6` 也照样能列 |
| 会话类型 | 表头 `origin`：`subagent`、`side`（0.3 的侧栏对话）、`rewind`（0.3 的回退分支）；其余按 ID 前缀归类 |
| 压缩 | zstd 按魔数逐帧解（多帧拼接不会只读到第一帧）、gzip、纯文本；`zstd` 能力只上报，不假设 |
| 路由注册 | 依次尝试 `requestBody` → `body` → 都不带 → `methods`，第一个被接受的生效 |
| 客户端挂载点 | 主面板 `main` / `main.panel` / `workspace.main`；侧边栏 `sidebar.panellist` / `sidebar.panels` / `sidebar`；`locale` 与 `uiWorkspace` 都是软依赖，本地化服务不存在时干脆不声明 `locale`，避免注册被拒 |

探测不到关键的东西时它会说出来：索引读不出、没有数据根、zstd 不可用，表格上方会出现红色提示条，而不是安静地显示一个空列表。

## 安全边界

- 除删除路径外全部只读。
- 会话 ID 必须以 UUID 结尾、不含 `..`，目录必须位于某个会话根之内；删除来源与恢复目标各自再校验一次。
- 安装与恢复都不覆盖已存在的同名目录。
- 写索引前备份、写临时文件、回读校验，失败回滚；索引的形态与无关字段原样保留。
- 删除时把该会话在索引里的引用清掉，恢复时用批次 `manifest.json` 里记录的引用写回——不依赖索引里还留着这个 id。

## 安装

包名是 **`@mrbisnb/dsh-session-cleaner`**，不是裸的 `dsh-session-cleaner`：npm 上那个名字属于另一位作者（`fountunt`），按裸名安装会装到别人的插件。

从 GitHub 源码装（会跟随 `main` 分支）：

```sh
dsh plugin --profile <name> add github:mrbISNB/dsh-session-cleaner
```

或直接用 [v1.1.0 Release](https://github.com/mrbISNB/dsh-session-cleaner/releases/tag/v1.1.0) 里的预打包文件：

```sh
dsh plugin --profile <name> add ./mrbisnb-dsh-session-cleaner-1.1.0.tgz
```

从本地仓库装（适合改了代码先在本机试）：

```sh
dsh plugin --profile <name> add <本目录路径>
```

装好后重启客户端，侧边栏出现 **🧹 会话管理** 即生效。

## 数据落在哪

- CSV 导出目录按 `DSH_SESSION_EXPORT_DIR` → `~/Downloads` → `~/` 依次回退，可用环境变量指定。
- 删除的会话进入 `<DSH_HOME>/session-trash/<批次>/`，每批带一个 `manifest.json` 记录原位置与索引引用。
- 标题缓存写在 `<DSH_HOME>/storages/mrbisnb-session-cleaner/titles.json`。
- 插件本身不写任何其他位置，除删除路径外全部只读。

## 测试

```sh
# 兼容层断言：3 种索引形态 × 5 种会话格式 + 一整套 DSH 0.3 场景与预览场景，共 96 条
node test/compat-test.mjs

# 迁移验证：模拟 profile 整份复制到别的盘，共 17 条
node scripts/relocation-check.mjs
```

`npm test` 跑的是前者。测试脚手架在临时目录里造出几种布局的假 DSH home，用桩 cordis 上下文驱动插件自己的 HTTP 路由：3 种索引形态 × 5 种会话格式、拒绝 `requestBody` 的宿主下注册路由、删除 → 索引清理 → 恢复回写引用、`DELETE` 口令、以及没有索引文件的场景。不触碰任何真实数据。

## 许可证

MIT