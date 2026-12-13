# Changelog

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