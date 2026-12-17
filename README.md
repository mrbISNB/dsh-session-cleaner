# @mrbisnb/dsh-session-cleaner

English | [中文](README.zh.md)

> **Notice**: this project is written and maintained by AI.

A session manager panel for DeepSeek Harness: it lists **every session on disk** — including the ones the sidebar never shows (archived, subagent, taskboard / run / task / review) — and lets you inspect, open, export and delete them.

Deleting is recoverable: a session moves into `~/.dsh/session-trash` first, can be restored from the plugin's own trash tab, and only a typed `DELETE` removes it for good.

[v1.2.16](https://github.com/mrbISNB/dsh-session-cleaner/releases/tag/v1.2.16) · [Marketplace entry](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/22852) · MIT

> Known issues and what is still unverified are listed in the [v1.2.16 release notes](https://github.com/mrbISNB/dsh-session-cleaner/releases/tag/v1.2.16).

## What it adds

- A **会话管理** entry in the sidebar (order 60) that opens a full-width panel.
- **Statistics**: total, visible, disk usage, workspaces, archived, plus a breakdown by session kind.
- **Search** over title / workspace / id; filters for workspace, kind, archived state and last-active range (7/30/90 days); sortable headers.
- **Details drawer**: a transcript preview of up to 24 lines (user prompts and assistant replies only, one clipped line each; fenced code becomes `（代码已省略）`; tool calls take no lines and only errors survive as `tool 报错：…`, at most 3), then event counts, the first three prompts, models and tools used.
- **Row actions**: open the session, reveal its folder, export the current view as CSV, copy the selected titles.
- **Trash tab**: restore / permanently delete / empty, by batch; permanent delete needs a typed `DELETE`.
- **Right-click delete on workspace sessions** (0.3): right-click a session row in the client's own sidebar and the menu gains **删除会话**; the first click turns it into `确认删除？再点一次` and a second click within 4 seconds does the delete. The client list refreshes on the spot, no page reload.
- A **compatibility line** at the bottom: data root, session-root count, index shape, whether zstd is available, formats found, how many titles were unreadable.

## Compatibility

The host half probes instead of assuming, so one build runs on old and new Harness releases:

- **DSH releases**: `0.2.0-rc.2` … `0.2.2-rc.5`, `0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0-rc.3`; `engines.dsh` = `>=0.2.0-rc.1 <0.4.0-0`.
- **Data roots**: `DSH_HOME`, `~/.dsh`, `%APPDATA%\@deepseek-ai\dsh-desktop\sessions`, `.dsh\storages\sessions` — every root that exists is scanned.
- **Index**: v2 (`unit/global/tables.workspaces`), array, flat map; the shape read is the shape written back, 0.3 keys preserved.
- **Session files**: `session.v1…v5.jsonl.zstd`, `.gz`, `.json`, `.jsonl`; the version digit is read, so a future `v6` still lists.
- **Compression**: zstd decoded frame by frame by magic number, gzip, plain text.
- **Kinds**: `origin` `subagent` / `side` / `rewind` / `fork` (new in 0.3.0-rc.2), otherwise from the id prefix.
- **Mount points**: panel `main` / `main.panel` / `workspace.main`; sidebar `sidebar.panellist` / `sidebar.panels` / `sidebar`; `locale` is optional and dropped when the locale face is absent.

When something essential is missing it shows a red bar above the table instead of a quietly empty list.

## Safety

- Read-only everywhere except the delete path.
- Session ids must end in a UUID and contain no `..`; directories must sit under a session root; delete and restore each validate.
- Never overwrites an existing directory; the index is backed up, written via a temp file and read back, rolled back on failure.
- Delete clears the index reference; restore writes it back from the batch `manifest.json`.

## Install

The package is **`@mrbisnb/dsh-session-cleaner`**. The bare name `dsh-session-cleaner` on npm belongs to another author (`fountunt`) and installs the wrong plugin.

```sh
dsh plugin --profile <name> add github:mrbISNB/dsh-session-cleaner
dsh plugin --profile <name> add ./mrbisnb-dsh-session-cleaner-1.2.3.tgz
dsh plugin --profile <name> add <path-to-this-repo>
```

Restart the client afterwards; **🧹 会话管理** in the sidebar means it is live.

## Where data goes

- CSV export: `DSH_SESSION_EXPORT_DIR` → `~/Downloads` → `~/`.
- Deleted sessions: `<DSH_HOME>/session-trash/<batch>/`, each batch with a `manifest.json`.
- Title cache: `<DSH_HOME>/storages/mrbisnb-session-cleaner/titles.json`.

## Tests

```sh
node test/compat-test.mjs         # 106: index shapes × session formats + 0.3 scenarios + preview + sidebar menu
node test/edge-test.mjs           # 33: regression (incl. CSV injection)
node scripts/relocation-check.mjs # 17: whole-profile relocation
```

Tests build fake DSH homes in a temp dir and drive the plugin's own HTTP routes through a stub cordis context; no real data is touched.

## License

MIT
