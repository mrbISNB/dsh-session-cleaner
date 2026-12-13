# @mrbisnb/dsh-session-cleaner

English | [中文](README.zh.md)

A session manager panel for DeepSeek Harness. It lists **every session stored on disk**, including the ones the sidebar never shows — archived sessions, subagent sessions, taskboard/run/task/review sessions — and lets you inspect, open, export and delete them.

Deleting is recoverable: a session first moves into `~/.dsh/session-trash`, can be restored from the plugin's own trash tab, and only a typed `DELETE` removes it for good.

[Release v1.1.0](https://github.com/mrbISNB/dsh-session-cleaner/releases/tag/v1.1.0) · [Marketplace entry](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/21847) · MIT

## What it adds

- A **会话管理** entry in the sidebar (order 60) that opens a full-width panel.
- **Statistics**: total sessions, visible count, disk usage, workspace count, archived count, plus a usage breakdown by session kind.
- **Search** across title, workspace and session id, and four filters — workspace, kind, archived state, and last-active range (7/30/90 days, older). Column headers sort by title, workspace, kind, size or last activity.
- **Details drawer** for any session: a condensed transcript up to 24 lines (user messages, assistant replies, tool calls each clipped to one line, consecutive tool runs collapsed, injected scaffolding skipped), event counts, the first three user prompts, models used, and tools called.
- **Actions**: open the session, reveal its folder, export the current view as CSV, copy the selected titles as a list.
- **Trash tab**: every batch you deleted, with restore, permanent delete, and empty-trash. Permanent delete requires typing `DELETE`; the word is checked case-sensitively.
- **Compatibility status** printed at the bottom of the list: data root, session-root count, index shape, zstd availability, file formats found, and how many titles could not be read.

## Compatibility

The host half probes its environment instead of assuming it, so one build runs on older and newer Harness releases:

| Surface | Variants handled |
| --- | --- |
| DSH releases | `0.2.0-rc.2` … `0.2.2-rc.5` and `0.3.0-rc.1`; declared in `engines.dsh` (`>=0.2.0-rc.1 <0.4.0-0`) and listed one by one in `dsh.compatibility.dshReleases` |
| Data root | `DSH_HOME`, `~/.dsh`, `%APPDATA%\@deepseek-ai\dsh-desktop\sessions`, `.dsh\storages\sessions` — every root that exists is scanned |
| Workspace index | `storages\workspace.json`, `workspace.json`, `storages\workspaces.json` |
| Index shape | v2 (`unit/global/tables.workspaces`), array (`workspaces: []` or a bare array), flat map — writes keep the shape that was read, including the 0.3 keys `initialized` / `defaultWorkspaceId` / `workspaceIds` / `pendingMutation` |
| Project folders | any one-level folder under a sessions root: `--<cwd>--` (0.3 derives it from the working directory), `_no-cwd` (0.3 sessions without a cwd), and the older title-shaped names; `--E-dsh-work--` is shown as `E:\dsh\work` |
| Session file | `session.v1…v5.jsonl.zstd`, `session.jsonl.zstd`, `session.v*.jsonl.gz`, `session.jsonl.gz`, `session.v*.json`, `session.v*.jsonl`, `session.jsonl` — the version digit is read, not assumed, so a future `v6` still lists |
| Session kind | header `origin`: `subagent`, `side` (0.3 sidebar conversations), `rewind` (0.3 rolled-back branch); anything else falls back to the id prefix |
| Compression | zstd decoded frame by frame by its magic number, gzip, or plain text; `zstd` availability is reported, not assumed |
| Route registration | tries `requestBody`, then `body`, then neither, then `methods` — the first accepted form wins |
| Client slots | panel: `main` / `main.panel` / `workspace.main`; sidebar: `sidebar.panellist` / `sidebar.panels` / `sidebar`; `locale` and `uiWorkspace` are optional and the `locale` declaration is dropped entirely when the locale face is absent |

When something is missing the plugin says so — a red bar above the table for an unreadable index, no data root, or no zstd; the compatibility line at the bottom always shows what was detected.

## Safety model

- Everything is read-only except the delete path.
- A session id must end in a UUID, must not contain `..`, and its directory must sit inside a sessions root; the same test is repeated on the trash source and the restore target.
- Install and restore never overwrite an existing directory.
- The index file is backed up, written to a temporary file, read back for verification, and rolled back on failure. Its shape and all unrelated fields are preserved.
- Deleting a session removes its entries from the workspace index; restoring puts them back from the batch manifest, so a restore does not depend on the index still mentioning the session.

## Install

The package is named **`@mrbisnb/dsh-session-cleaner`** on purpose: the npm name `dsh-session-cleaner` belongs to another author (`fountunt`), and installing by that bare name would fetch their plugin instead.

From source on GitHub (tracks `main`):

```sh
dsh plugin --profile <name> add github:mrbISNB/dsh-session-cleaner
```

Or from the prebuilt tarball attached to [v1.1.0](https://github.com/mrbISNB/dsh-session-cleaner/releases/tag/v1.1.0):

```sh
dsh plugin --profile <name> add ./mrbisnb-dsh-session-cleaner-1.1.0.tgz
```

From a local checkout (when you have changed the code and want to try it on this machine first):

```sh
dsh plugin --profile <name> add <path-to-this-folder>
```

Restart the client afterwards; the **🧹 会话管理** entry appears in the sidebar.

## Where data lands

- CSV export resolves `DSH_SESSION_EXPORT_DIR`, then `~/Downloads`, then `~/` — set the variable to pin it.
- Deleted sessions go to `<DSH_HOME>/session-trash/<batch>/`, each batch carrying a `manifest.json` with the original location and index references.
- Title cache lives at `<DSH_HOME>/storages/mrbisnb-session-cleaner/titles.json`.
- Nothing else is written, and everything outside the delete path is read-only.

## Tests

```sh
# compatibility layer: 3 index shapes × 5 session formats + a DSH 0.3 fixture, 87 assertions
node test/compat-test.mjs

# defect regressions: 26 assertions
node test/edge-test.mjs

# relocation check: profile copied to another drive, 17 assertions
node scripts/relocation-check.mjs
```

`npm test` runs the first one. The harness builds throwaway DSH homes in several layouts and drives the plugin through its own HTTP routes with a stub cordis context: three index shapes × five session formats, route registration on a host that rejects `requestBody`, delete → index cleanup → restore with reference write-back, the `DELETE` token, the no-index case, and a DSH 0.3 fixture (`--cwd--` / `_no-cwd` folders, `side` / `rewind` / `subagent` origins, an index carrying `initialized` / `defaultWorkspaceId` / `workspaceIds` / `pendingMutation`). No real data is touched.

## License

MIT