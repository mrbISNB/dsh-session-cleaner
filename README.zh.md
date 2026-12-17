# @mrbisnb/dsh-session-cleaner

[English](README.md) | 中文

> **声明**：本项目由 AI 编写与维护。

给 DeepSeek Harness 用的会话管理面板：列出**磁盘上全部会话**——包括侧边栏从不显示的那些（已归档、子会话、任务板 / 任务 / 运行 / 审查类）——并支持查看、打开、导出、删除。

删除可恢复：先进入 `~/.dsh/session-trash`，可在插件自己的回收站页签里还原；只有手动输入 `DELETE` 才永久删除。

[v1.2.16](https://github.com/mrbISNB/dsh-session-cleaner/releases/tag/v1.2.16) · [插件市场](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/22852) · MIT

> 已知问题与未验证项见 [v1.2.16 更新说明](https://github.com/mrbISNB/dsh-session-cleaner/releases/tag/v1.2.16)。

## 功能

- 侧边栏 **🧹 会话管理**（order 60），点开是全宽面板。
- **统计**：总数、显示数、占用空间、工作区数、归档数，以及按会话类型的占用分布。
- **搜索**匹配标题 / 工作区 / 会话 ID；筛选按工作区、类型、归档、最近活跃（7/30/90 天）；表头可排序。
- **详情抽屉**：24 行以内的内容预览（只有用户提问和助手回复，每条一行并截断；代码块收成「（代码已省略）」；工具调用不占行，报错单独成行 `工具名 报错：…`，最多 3 条），再是事件数、前三条提问、用到的模型与工具。
- **行操作**：打开会话、打开所在文件夹、导出当前视图为 CSV、复制所选清单。
- **回收站**：按批次恢复 / 永久删除 / 清空，永久删除需输入 `DELETE`。
- **工作区会话右键删除**（0.3）：在客户端自带的侧栏会话行上右击，菜单里多一项「删除会话」，第一次点变「确认删除？再点一次」，4 秒内再点才真删；删完客户端列表当场刷新，不用重载页面。
- 列表底部常驻**兼容状态**：数据目录、会话根数量、索引形态、zstd 是否可用、扫到的格式、多少标题读不出。

## 兼容

宿主端先探测再适配，同一份包跑在旧版与新版 Harness 上：

- **DSH 版本**：`0.2.0-rc.2` … `0.2.2-rc.5`、`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3`；`engines.dsh` = `>=0.2.0-rc.1 <0.4.0-0`。
- **数据根**：`DSH_HOME`、`~/.dsh`、`%APPDATA%\@deepseek-ai\dsh-desktop\sessions`、`.dsh\storages\sessions`，有几个扫几个。
- **索引**：v2（`unit/global/tables.workspaces`）、数组、扁平映射；写回保持原形态，0.3 的新键原样保留。
- **会话文件**：`session.v1…v5.jsonl.zstd`、`.gz`、`.json`、`.jsonl` 全认；版本号是读出来的，将来 `v6` 也能列。
- **压缩**：zstd 按魔数逐帧解（多帧拼接不会只读第一帧）、gzip、纯文本。
- **会话类型**：`origin` 的 `subagent` / `side` / `rewind` / `fork`（0.3.0-rc.2 新增），其余按 ID 前缀归类。
- **挂载点**：面板 `main` / `main.panel` / `workspace.main`，侧边栏 `sidebar.panellist` / `sidebar.panels` / `sidebar`；`locale` 是软依赖，没有就不声明。

探测不到关键东西时会在表格上方出红色提示条，而不是安静显示空列表。

## 安全

- 除删除路径外全部只读。
- 会话 ID 必须是 UUID 结尾、不含 `..`，目录必须在会话根内；删除与恢复各校验一次。
- 不覆盖已存在的同名目录；写索引前备份、写临时文件、回读校验，失败回滚。
- 删除时清掉索引里的引用，恢复时按批次 `manifest.json` 写回。

## 安装

包名是 **`@mrbisnb/dsh-session-cleaner`**。npm 上的裸名 `dsh-session-cleaner` 属于另一位作者（`fountunt`），按裸名装会装错。

```sh
dsh plugin --profile <name> add github:mrbISNB/dsh-session-cleaner
dsh plugin --profile <name> add ./mrbisnb-dsh-session-cleaner-1.2.3.tgz
dsh plugin --profile <name> add <本目录路径>
```

装好后重启客户端，侧边栏出现 **🧹 会话管理** 即生效。

## 数据落在哪

- CSV 导出目录：`DSH_SESSION_EXPORT_DIR` → `~/Downloads` → `~/`。
- 删除的会话：`<DSH_HOME>/session-trash/<批次>/`，每批带 `manifest.json`。
- 标题缓存：`<DSH_HOME>/storages/mrbisnb-session-cleaner/titles.json`。

## 测试

```sh
node test/compat-test.mjs        # 106 条：索引形态 × 会话格式 + 0.3 场景 + 预览 + 侧栏右键
node test/edge-test.mjs          # 33 条：缺陷回归（含 CSV 注入）
node scripts/relocation-check.mjs # 17 条：整份迁到别的盘
```

测试在临时目录造假的 DSH home，用桩 cordis 上下文驱动插件自己的 HTTP 路由，不碰真实数据。

## 许可证

MIT
