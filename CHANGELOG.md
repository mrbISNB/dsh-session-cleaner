# Changelog

## 1.2.16

工作区侧栏会话右键可以删会话了，删完客户端列表当场刷新；顺带堵掉一个导出的安全洞。

功能：

- **工作区会话右键删除**：挂在客户端自带的 `sidebar.workspaces.session.menu.item` 上，右击侧栏里的会话行，菜单第 7 项「删除会话」；无弹窗，第一次点变「确认删除？再点一次」，4 秒内再点才真删，超时自动复原。
- **删完列表当场消失**：渲染端拿 `sessions` 服务调 `refresh()`，删除 / 恢复 / 永久删除后各刷一次，不用重载页面。
- 删掉的是进回收站（`$DSH_HOME/session-trash/<时间戳>/`），面板里能恢复或永久删除。
- 兼容声明加 `0.3.0-rc.3`。
- 导出 CSV 时，以 `= + - @` 开头的会话标题会加单引号前缀——标题来自磁盘上的会话文件，属于外部输入，不加前缀会被 Excel 当公式执行（CSV 注入）。

明确未解决的问题：

- **「删完立刻消失」缺一条真会话的视觉证据**。右击菜单、两段式确认、请求体、渲染端 `refresh` 绑定都是真实页面实测过的，但没删过真实会话确认那一行是否立刻消失。删的是回收站可恢复的，删错了能捞回来。
- **宿主侧没有刷新列表的能力**。宿主 `sessions` 是会话运行时（`enter`/`prepare`/`flush`），没有 `refresh()`；刷新完全依赖渲染端。若 DSH 以后收掉渲染端的 `refresh()`，同步会退回「要重载页面才消失」。
- `sync` 动作里的宿主侧兜底实际上永远返回 `no-sessions-service`，属于死代码，留着只为日志。
- 面板自己的「重新扫描」只刷新插件自己的列表，不触发客户端列表刷新；只有删除 / 恢复 / 永久删除才会。
- 右键菜单挂的是 rc.3 里的 legacy 插槽；官方新路子是 ui-context-menu 服务（带 item id 与资源限制），legacy 位被移除后菜单项会静默消失。
- 多窗口 / 多客户端同时删同一条会话没测过，可能出现一边刷新了另一边还留着。
- 导出文件名精确到秒，同一秒导两次会覆盖前一个文件。
- 0.2.x 客户端没实测右击菜单；老版本没有这个插槽时菜单项不出现，但插件其余功能正常。

## 1.2.14

删除后客户端自己的会话列表会立刻刷新，不用重启。

- 真机把两边的 `sessions` 服务都摸清了：宿主侧的 `sessions` 是会话运行时（`enter`/`prepare`/`flush`），没有重载列表的能力；能重载列表的 `refresh()` / `refreshProjections()` 在**渲染端**的 `sessions` 服务上。
- 渲染端用 `ctx.inject(['sessions'], cb)` 拿到那个服务（不写 `inject`，拿不到就不影响加载），删除、恢复、永久删除之后都调一次 `refresh()`。
- 面板里那句「客户端自身列表没自动刷新」的提示删掉了——现在它不成立，留着只会误导。
- 诊断文件升级：`mount-host.json` 记宿主侧服务形状与候选方法，`mount.json` 记渲染端绑定结果（实测 `sessionsBound: true, hasRefresh: true`）。
- 调试脚本：`scripts/cdp-eval.mjs`（页面里跑任意 JS）、`scripts/seed-live-session.mjs`（造/删一次性测试会话）、`scripts/ui-test-delete-refresh.mjs`（新建→右击删除→看是否立刻消失）。
- 测试：106 条兼容断言 + 30 条缺陷回归 + 17 条迁址断言。

## 1.2.13

启动时把 `sessions` 服务的可用性写进诊断文件。

- `mount-host.json` 多一个 `sessions` 字段：`{found, refresh, refreshProjections}`。以前「删除后客户端列表不刷新」只能靠界面观察，现在一眼能看出宿主有没有拿到刷新能力。
- 逻辑没变，只是把 1.2.7 那个探针结果落盘，便于下次换客户端版本时直接比对。
- 测试：106 条兼容断言 + 30 条缺陷回归 + 17 条迁址断言。

## 1.2.9

工作区会话右键里的「删除会话」条目不弹系统对话框了。

- 确认改成两段式：第一次点变成「确认删除？再点一次」，4 秒内再点才真删，超时自动复原。原来用 `window.confirm`，会在客户端里弹出和界面风格不搭的系统模态框。
- 条目补上 `role="menuitem"`，和菜单里其他项一样有菜单语义。
- 真机验收脚本 `scripts/ui-check-sidebar-menu.mjs`：连 DevTools，右击工作区会话行，检查菜单项与两段式点击；点击时把页面里的 `fetch` 临时换成拦路版本，只核对请求体是 `trash` + 正确 `sessionId`，不真的删数据。
- 测试：106 条兼容断言 + 30 条缺陷回归 + 17 条迁址断言。

## 1.2.8

删除按钮接到客户端自带的会话右键菜单里。

- 位置：工作区侧栏里任意一条会话的右键菜单（`sidebar.workspaces.session.menu.item`），排在复制 ID / 本机目录之后、归档之前，红色「删除会话」。
- 拿到的是插槽给的 `sessionId`、`displayTitle`、`useMenuOpenState`，不靠猜 DOM；点完自动收起菜单，删完弹一条轻提示。
- 删除动作仍走插件自己的 `trash`——先进 `session-trash` 可恢复，不是直接清盘。
- 面板里列表的右键菜单保留（1.2.6 加的那套），两处都能删。
- 测试：105 条兼容断言（新增 4 条右键插槽检查）+ 30 条缺陷回归 + 17 条迁址断言。

## 1.2.7

修 1.2.5 里没真正生效的「删除后刷新客户端列表」。

- 实机联调发现：`ctx.sessions` 直接读永远是 `undefined`——cordis 会把没写进 `inject` 的服务藏起来，所以 1.2.5 的同步其实一直返回 `no-sessions-service`，删除后客户端列表照样不刷新。
- 修法：改用官方文档说的 `ctx.get('sessions')` 取服务，取不到再退回 `ctx.sessions`；`inject` 仍然不加，避免在没这个服务的版本上整体不加载。
- 测试脚本补真机探针：`scripts/ui-probe.mjs`（DevTools 连进客户端，开面板、右击行、验证菜单与确认弹窗，取消后不动数据）、`scripts/ui-probe-api.mjs`（在页面里直接打 scan / sync 接口）、`scripts/asar-grep.mjs`（查 asar 里的契约）。
- 测试：101 条兼容断言 + 30 条缺陷回归 + 17 条迁址断言。

## 1.2.6

会话列表支持右击操作。

- 会话行上点右键弹出菜单：删除会话、会话详情、打开所在文件夹、复制会话 ID。
- 「删除会话」走的是原来的回收站流程——先进 `session-trash`，确认弹窗照旧，事后可恢复；不是直接清盘。
- 菜单用固定定位，列表滚动容器不会把它裁掉；点空白处、滚动、按 Esc、改窗口大小都会自动收起；贴近窗口右下边缘时会自动往回收。
- 测试：101 条兼容断言（新增 5 条右击菜单检查）+ 30 条缺陷回归 + 17 条迁址断言。

## 1.2.5

删除会话后不再「删了还显示」。

- 根因：客户端把会话列表和投影缓存在内存里，本插件直接搬磁盘目录，客户端并不知道。文件已经不在磁盘上，列表里那条却还在，看着就像没删掉。
- 修法：删除（移入回收站）、恢复、永久删除成功后，宿主端调用客户端的 `sessions.refresh()` 让它重读磁盘列表，并对涉及的会话逐个 `refreshProjections(id)` 重载投影。没有 `sessions` 服务的老版本不会因此挂掉，只是不做同步。
- 新增 `sync` 动作，面板可以随时手动触发一次同步。
- 面板提示会区分「已删除」和「客户端列表没自动刷新」（后者才需要重载页面或重启）。
- 依赖注入保持原样，`sessions` 是运行时按需取用，不会让插件在没这个服务的版本上整体不加载。
- 测试：96 条兼容断言 + 30 条缺陷回归（新增 4 条同步断言）+ 17 条迁址断言。

## 1.2.4

适配 DeepSeek Harness 0.3.0-rc.2 / 0.3.0-rc.3。

- 声明加 `0.3.0-rc.2`、`0.3.0-rc.3`（`dsh.compatibility.dshReleases`）；`engines.dsh` 不变，仍覆盖 `>=0.2.0-rc.1 <0.4.0-0`。
- rc.3 实测未变的契约：`SESSION_FORMAT_VERSION` 仍是 4、`origin` 枚举仍是 `subagent` / `side` / `rewind`、`sidebar.panellist` 仍是侧栏插槽、`__ModuleLoader__` 按包名解析、`requestBody` 与 `dsh.bundle.patch` 仍在。rc.3 里新出现的 `branch` 属于 git 面板（forge/worktree），与会话无关。1.2.4 在 rc.3 上实机挂载正常（`mount.json` 无报错，宿主 `dshHome` 已指向新的 `E:\AI\dsh\home`）。
- 新增会话类型 `fork`：0.3.0-rc.2 的分叉会话在列表里归为「分叉」，不再当成普通对话。
- 修掉诊断文件里写死的版本号：`storages/mrbisnb-session-cleaner/mount-host.json` 现在报真实安装版本，以前不管装哪版都写 1.2.0。
- 实测 rc.2 未变的契约：`SESSION_FORMAT_VERSION` 仍是 4、`sidebar.panellist` 仍是侧栏插槽、`__ModuleLoader__` 按包名解析、`ctx.connection.fetch.register` 仍接受 `requestBody`、`dsh.bundle.patch` 仍在。
- 测试：96 条兼容断言 + 26 条缺陷回归 + 17 条迁址断言。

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