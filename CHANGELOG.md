# Changelog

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