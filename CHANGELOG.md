# Changelog

## 1.2.3

预览只留对话和报错。

- 工具调用不再占行：不管调用了几次，预览里都不出现工具名和参数，也不再出现「…另有 N 次工具调用」。
- 只剩报错：工具结果报错时显示一行 工具名 报错：…（工具名靠 callId 和调用对上），一次最多 3 条，多的收成「…另有 N 次报错」。
- 同一条报错连着出现（重试同一个失败调用）只留第一行，其余算进「另有 N 次报错」。
- 顺手过滤掉客户端塞进对话里的脚手架：「You are repeating the exact same tool call…」「[DVR image-history format…]」「Vision Router trusted execution metadata…」。
- 测试：95 条兼容断言 + 26 条缺陷回归 + 17 条迁址断言。

## 1.2.2

预览只看"说了什么"，不看"写了什么"。

- 会话里的代码不再进预览：三个反引号围起来的代码块整体变成「（代码已省略）」，行内代码只脱掉反引号。
- 报错保留：代码块里带报错的行会跟在占位符后面显示（… （代码已省略）；报错：Error: connect ECONNREFUSED …），工具结果里 `isError` 的结果单独成行 工具名 报错：…，而且不参与连续工具调用的收拢，不会被「另有 N 次」吃掉。
- 报错按行首判定（`Error:`、`exit code`、`ECONNREFUSED`、`报错：`……），所以搜索结果标题里出现「报错」两个字、任务列表里带 `failed` 都不会被误当成报错。
- 一次预览最多留 3 条报错，多出来的收成一行「…另有 N 次报错」，避免版面被报错吃光。
- 工具调用的参数只留路径、模式、查询词、URL 这类"指向什么"的字段；命令、脚本、文件内容不再显示。
- 测试：96 条兼容断言 + 26 条缺陷回归 + 17 条迁址断言。

## 1.2.1

重新上传：1.2.0 的功能原样带出，代码无改动，只是把版本号往前挪一格并重新发一次。

- 详情抽屉的内容预览：最多 24 行，用户提问 / 助手回复 / 工具调用各一行，连续的工具调用收成「…另有 N 次」，注入的 system-reminder 等脚手架被过滤。
- 客户端模块改用包名注册（@mrbisnb/dsh-session-cleaner）。之前用短 id 注册，模块挂在没人查的名字下，面板装好了却始终不出现，且任何日志都不报错。
- 测试：87 条兼容断言 + 26 条缺陷回归 + 17 条迁址断言。

## 1.2.0

The details drawer now shows a condensed transcript, so a session can be recognised without opening it.

- New "内容预览" block at the top of the drawer: up to 24 lines of user messages, assistant replies and tool calls, each clipped to 400 characters and flattened to one line. Reasoning blocks, usage counters, state snapshots and every other event type are dropped, so the block reads as a summary rather than a dump.
- Tool calls render as one line — the tool name plus a 90-character summary of its input — instead of the raw payload. Runs of consecutive tool calls collapse to two lines plus "…另有 N 次工具调用", so a tool-heavy session still shows the assistant's replies.
- Injected scaffolding is filtered out: leading `<system-reminder>`-style blocks are stripped, and messages that are nothing but injected preambles (skill catalogue, mnemonic snapshot, time-sample note, background-job notice) are skipped. The first line of the preview is the user's actual opening request.
- When there is more than the block shows, it says so ("只显示最前面的几条，后面还有内容"). Long files are read through the same 24 MB window as the rest of the detail view, so the preview costs no extra I/O.
- Nothing else changes: the list, filters, statistics, CSV export, trash, restore and permanent delete behave exactly as in 1.1.0.
- Fixed a silent no-op deploy: the client bundle registered itself under the short id `mrbisnb-session-cleaner`, while the client-modules host looks a bundle up by the package name it was mounted as. The module loaded into a name nothing ever queried, so `apply` never ran and the panel simply never appeared — no error anywhere. The loader id is now `@mrbisnb/dsh-session-cleaner`.
- Both halves now leave a breadcrumb so this failure class is diagnosable from outside: the host writes `storages/mrbisnb-session-cleaner/mount-host.json` when `apply` runs, and the client posts back which slot names it managed to mount (`mount.json`).- Tests: 87 assertions (was 75) — role order, the 24-line ceiling, the truncated flag, filtering of reasoning / usage events, stripping of injected blocks, skipping of scaffold-only messages, and collapsing of tool runs.

## 1.1.0

Adds DeepSeek Harness 0.3.0-rc.1 to the supported range and says so.

- `engines.dsh` is now `>=0.2.0-rc.1 <0.4.0-0`, and `dsh.compatibility.dshReleases` lists `0.2.0-rc.2`, `0.2.1-rc.2`, `0.2.2-rc.1`, `0.2.2-rc.5` and `0.3.0-rc.1`.
- Session kinds now follow the header `origin`: `side` (0.3 sidebar conversations) shows as 侧栏对话 and `rewind` (0.3 rolled-back branches) as 回退; `subagent` keeps 子会话. Everything else still falls back to the id prefix, and the filters pick the new kinds up automatically.
- Sessions stored under a cwd-derived project folder (`--<cwd>--`) or under `_no-cwd` are listed like any other, with `--E-dsh-work--` rendered as `E:\dsh\work`.
- The title cache stores the origin as well (schema `v2` → `v3`), so a cached scan classifies sessions exactly like a fresh one.
- The client drops the `locale` slot option when the build has no locale face: since 0.3 the slot registry refuses to render an entry whose dictionary namespace was never installed, and locale is packaged separately there.
- Verified against the 0.3.0-rc.1 packages: workspace index still `storages/workspace.json` with `defineDomain` version 2, session format version 4, `sidebar.panellist` still a root list slot, `ctx.connection.fetch.register({ path, methods, requestBody, fetch })` unchanged, `dsh.bundle.patch` / `dsh.client.{platform,immediately}` unchanged.
- Tests: 75 assertions (was 57), including a full 0.3 fixture with `side` / `rewind` / `subagent` origins, `--cwd--` and `_no-cwd` folders, and an index carrying `initialized` / `defaultWorkspaceId` / `workspaceIds` / `pendingMutation` that must survive delete and restore. `scripts/relocation-check.mjs` still 17/17.

## 1.0.0

First public release.

- Sidebar panel listing every session on disk, including archived, subagent, taskboard, task, run and review sessions.
- Statistics cards, usage breakdown, search, four filters, sortable columns.
- Details drawer with event counts, first user prompts, models and tools.
- Open session, reveal folder, CSV export, copy list.
- Delete to a recoverable trash; restore, permanent delete with the `DELETE` token, empty trash.
- Multi-version compatibility: data roots, workspace index shapes, session file formats and compression, route registration options, client slot names and locale are all probed at runtime.
- Compatibility status line and warning bar for unreadable environments.
- Test harness: 57 assertions over three index shapes and five session formats; plus `scripts/relocation-check.mjs` (17 assertions) proving the plugin still works after being copied, moved or installed elsewhere.
- All paths are derived from `USERPROFILE` / `DSH_HOME` at runtime: CSV export goes to `~/Downloads` (or `DSH_SESSION_EXPORT_DIR`), never to a hard-coded location.