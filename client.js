/**
 * Client half: a sidebar panel that lists every session on disk.
 *
 * Read-only for the sessions themselves: the only destructive action is
 * "delete", which first moves a session into ~/.dsh/session-trash and can be
 * undone from the trash tab. Permanent removal needs the DELETE token.
 */

window.__ModuleLoader__.load({
  // Must be the package name verbatim: the client-modules host resolves the
  // bundle by `require.resolve('<row-name>/package.json')` and hands it to the
  // loader under this exact id. A short id registers the module under a name
  // nothing looks up, and the panel silently never appears.
  id: '@mrbisnb/dsh-session-cleaner',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'mrbisnbSessionCleaner'
    const PANEL_ID = 'mrbisnb-session-cleaner'
    const CONFIG_GLOBAL = '__MRBISNB_SESSION_CLEANER__'
    const DEFAULT_SCAN = '/api/mrbisnb-session-cleaner/scan'
    const DEFAULT_ACTION = '/api/mrbisnb-session-cleaner/action'

    const zh = {
      title: '会话管理',
      intro: '磁盘上全部会话。点任意一行看详情；勾选后可批量移入回收站。',
      scan: '重新扫描',
      scanning: '扫描中…',
      total: '会话总数',
      shown: '当前显示',
      size: '占用空间',
      workspaces: '工作区',
      archived: '已归档',
      search: '搜索标题 / 工作区 / ID',
      allWorkspaces: '全部工作区',
      allKinds: '全部类型',
      allStates: '全部状态',
      stateLive: '仅未归档',
      stateArchived: '仅已归档',
      allTime: '全部时间',
      last7: '最近 7 天',
      last30: '最近 30 天',
      last90: '最近 90 天',
      older: '90 天以前',
      export: '导出 CSV',
      exporting: '导出中…',
      copyList: '复制清单',
      failed: '读取失败',
      empty: '没有匹配的会话',
      loading: '正在读取全部会话，第一次会慢一些…',
      noTitle: '（无标题）',
      blank: '（空会话）',
      colTitle: '标题',
      colWorkspace: '工作区',
      colKind: '类型',
      colSize: '大小',
      colTime: '最近活跃',
      tagArchived: '归档',
      detailTitle: '会话详情',
      close: '关闭',
      openSession: '打开会话',
      revealFolder: '打开所在文件夹',
      copyId: '复制 ID',
      id: '会话 ID',
      path: '目录',
      createdAt: '创建时间',
      modified: '最近写入',
      cwd: '工作目录',
      origin: '来源',
      parent: '父会话',
      label: '标签',
      version: '格式版本',
      counts: '事件统计',
      preview: '内容预览',
      previewEmpty: '这个会话里还没有可预览的对话',
      previewCut: '只显示最前面的几条，后面还有内容',
      previewUnreadable: '读不出内容，可能是压缩格式不受支持',
      roleUser: '用户',
      roleAssistant: '助手',
      roleTool: '工具',
      prompts: '最早的消息',
      models: '模型',
      tools: '调用过的工具',
      noDetail: '正在读取…',
      detailFailed: '读取详情失败',
      deleteOne: '删除此会话',
      menuDelete: '删除会话',
      menuOpenFolder: '打开所在文件夹',
      menuCopyId: '复制会话 ID',
      deletePicked: '删除所选',
      picked: '已选',
      trashTab: '回收站',
      listTab: '会话列表',
      trashEmpty: '回收站是空的',
      trashNote: '删除的会话会先进这里，可随时恢复；永久删除才真正从磁盘移除。',
      restore: '恢复',
      purge: '永久删除',
      purgeAll: '清空回收站',
      confirmTitle: '确认删除',
      confirmTrashBody: '磁盘上的会话目录会被移到 ~/.dsh/session-trash，可随时恢复。',
      confirmPurgeBody: '永久删除不可恢复，会直接从磁盘移除会话目录。',
      confirmWar: '同时会清理 workspace.json 里指向它们的引用，改动前自动备份。',
      syncWarn: '客户端自身列表没自动刷新，需重载页面或重启才消失',
      cancel: '取消',
      goTrash: '移入回收站',
      goPurge: '永久删除',
      typeToken: '输入 DELETE 确认',
      working: '处理中…',
      deletedOk: '已移入回收站',
      restoredOk: '已恢复',
      purgedOk: '已永久删除',
      indexWarn: '索引清理失败',
    }

    const config = () => (typeof globalThis[CONFIG_GLOBAL] === 'object' && globalThis[CONFIG_GLOBAL] !== null ? globalThis[CONFIG_GLOBAL] : {})
    const scanPath = () => config().routePath || DEFAULT_SCAN
    const actionPath = () => config().actionPath || DEFAULT_ACTION

    const formatSize = (bytes) => {
      if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
      if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
      return `${Math.max(1, Math.round(bytes / 1024))} KB`
    }

    const formatTime = (time) => {
      if (!Number.isFinite(time) || time <= 0) return '-'
      const diff = Date.now() - time
      const minute = 60_000
      const hour = 60 * minute
      const day = 24 * hour
      if (diff < minute) return '刚刚'
      if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
      if (diff < day) return `${Math.floor(diff / hour)} 小时前`
      if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`
      return new Date(time).toLocaleDateString()
    }

    const formatDate = (time) => (Number.isFinite(time) && time > 0 ? new Date(time).toLocaleString('zh-CN', { hour12: false }) : '-')

    const shortId = (id) => id.replace(/^(session|mnemon-task-v1|mnemon-run-v1|mnemon-review-v1|mnemon-review-owner-v1|session-taskboard)-/u, '').slice(0, 8)

    /** One muted line stating what this build actually detected. */
    const compatLine = (compat) => {
      if (!compat) return ''
      const shapeName = { v2: 'v2 索引', array: '数组索引', flat: '扁平索引', none: '无索引' }[compat.indexShape] ?? compat.indexShape
      const parts = [
        `数据目录 ${compat.dshHome}`,
        `${compat.roots} 个会话根`,
        shapeName,
        `zstd ${compat.zstd ? '可用' : '不可用'}`,
        (compat.formats ?? []).length > 0 ? `格式 ${compat.formats.join(' / ')}` : '',
        compat.unreadable > 0 ? `${compat.unreadable} 个标题读不出` : '',
      ]
      return `兼容状态：${parts.filter(Boolean).join(' · ')}`
    }

    const cell = { padding: '7px 10px', fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
    const GRID = '26px minmax(0, 1fr) 150px 64px 78px 88px'
    const btn = { padding: '4px 10px', borderRadius: 6, cursor: 'pointer' }
    const btnSmall = { padding: '3px 9px', borderRadius: 5, cursor: 'pointer', fontSize: 12 }
    const danger = { ...btnSmall, color: '#e2564d', borderColor: 'rgba(226,86,77,0.5)' }

    const request = async (path, payload) => {
      const init = payload === undefined
        ? { method: 'GET', headers: { accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' }
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify(payload),
            credentials: 'same-origin',
            cache: 'no-store',
          }
      const response = await fetch(path, init)
      const body = await response.json().catch(() => null)
      if (!response.ok || body?.ok !== true) throw new Error(body?.error ?? `HTTP ${response.status}`)
      return body
    }

    function Stat(props) {
      return h('div', { style: { minWidth: 92, padding: '8px 10px', borderRadius: 8, background: 'rgba(127,127,127,0.10)' } },
        h('div', { style: { fontSize: 12, opacity: 0.65 } }, props.label),
        h('div', { style: { fontSize: 18, fontWeight: 600, marginTop: 2 } }, String(props.value)))
    }

    function Field(props) {
      return h('div', { style: { display: 'grid', gridTemplateColumns: '78px minmax(0, 1fr)', gap: 8, fontSize: 12, padding: '4px 0' } },
        h('div', { style: { opacity: 0.6 } }, props.label),
        h('div', { style: { wordBreak: 'break-all' } }, props.value))
    }

    /** Confirmation sheet: lists exactly what will be touched, then asks. */
    function ConfirmSheet(props) {
      const { items, mode, busy, onCancel, onConfirm } = props
      const [typed, setTyped] = React.useState('')
      const [ack, setAck] = React.useState(false)
      const purging = mode === 'purge'
      const ready = purging ? typed === 'DELETE' : ack
      const bytes = items.reduce((sum, item) => sum + (item.size ?? 0), 0)
      return h('div', {
        style: {
          position: 'absolute', inset: 0, zIndex: 20, background: 'rgba(0,0,0,0.45)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
        },
      },
        h('div', {
          style: {
            width: 460, maxWidth: '100%', maxHeight: '88%', overflow: 'auto', borderRadius: 10, padding: '14px 16px',
            background: 'var(--dsh-surface, #1f1f24)', border: '1px solid rgba(127,127,127,0.3)', boxShadow: '0 18px 48px rgba(0,0,0,0.45)',
          },
        },
          h('div', { style: { fontSize: 14, fontWeight: 600, marginBottom: 6 } }, `${zh.confirmTitle}（${items.length} 个，${formatSize(bytes)}）`),
          h('div', { style: { fontSize: 12, opacity: 0.75, marginBottom: 8 } }, purging ? zh.confirmPurgeBody : zh.confirmTrashBody),
          h('div', { style: { fontSize: 11, opacity: 0.6, marginBottom: 8 } }, zh.confirmWar),
          h('div', {
            style: { maxHeight: 190, overflow: 'auto', marginBottom: 10, border: '1px solid rgba(127,127,127,0.25)', borderRadius: 8 },
          },
            ...items.map((item) => h('div', {
              key: item.id,
              style: { padding: '6px 8px', fontSize: 12, borderBottom: '1px solid rgba(127,127,127,0.12)' },
            },
              h('div', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.title || item.label || item.id),
              h('div', { style: { opacity: 0.55, fontSize: 11, wordBreak: 'break-all' } }, `${item.id} · ${formatSize(item.size ?? 0)}`)))),
          purging
            ? h('input', {
                value: typed,
                onChange: (event) => setTyped(event.target.value.trim()),
                placeholder: zh.typeToken,
                style: { width: '100%', boxSizing: 'border-box', padding: '6px 9px', borderRadius: 6, fontSize: 12, background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,0.4)', marginBottom: 10 },
              })
            : h('label', { style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, marginBottom: 10, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: ack, onChange: (event) => setAck(event.target.checked) }),
                ` 我已确认，知道会移走这些会话目录`),
          h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
            h('button', { type: 'button', onClick: onCancel, disabled: busy, style: btn }, zh.cancel),
            h('button', {
              type: 'button',
              disabled: busy || !ready,
              onClick: () => onConfirm(purging ? typed : ''),
              style: { ...btn, background: 'rgba(226,86,77,0.16)', color: '#e2564d', border: '1px solid rgba(226,86,77,0.5)', opacity: busy || !ready ? 0.5 : 1 },
            }, busy ? zh.working : (purging ? zh.goPurge : zh.goTrash)))))
    }

    /**
     * The condensed transcript: who spoke and what was said, tool calls as one
     * line each. The host does the clipping; this only lays it out.
     */
    const ROLE_STYLE = {
      user: { label: zh.roleUser, color: '#4c8bf5' },
      assistant: { label: zh.roleAssistant, color: '#3fa46a' },
      tool: { label: zh.roleTool, color: '#b07d1f' },
    }

    function PreviewBlock(props) {
      const preview = props.preview
      const entries = Array.isArray(preview?.entries) ? preview.entries : []
      const box = {
        border: '1px solid rgba(127,127,127,0.25)', borderRadius: 8, maxHeight: 260, overflow: 'auto',
        background: 'rgba(127,127,127,0.06)',
      }
      if (entries.length === 0) {
        return h('div', { style: { marginTop: 8 } },
          h('div', { style: { fontSize: 12, opacity: 0.6, marginBottom: 4 } }, zh.preview),
          h('div', { style: { ...box, padding: '8px 9px', fontSize: 12, opacity: 0.6 } },
            preview?.truncated === true || props.failed ? zh.previewUnreadable : zh.previewEmpty))
      }
      return h('div', { style: { marginTop: 8 } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 } },
          h('div', { style: { fontSize: 12, opacity: 0.6 } }, zh.preview),
          h('div', { style: { fontSize: 11, opacity: 0.45, marginLeft: 'auto' } },
            preview?.truncated === true ? zh.previewCut : `${entries.length}`)),
        h('div', { style: box },
          ...entries.map((entry, index) => {
            const meta = ROLE_STYLE[entry.role] ?? { label: String(entry.role ?? ''), color: 'inherit' }
            return h('div', {
              key: index,
              style: { padding: '6px 9px', borderBottom: index === entries.length - 1 ? 'none' : '1px solid rgba(127,127,127,0.12)' },
            },
              h('div', { style: { fontSize: 11, color: meta.color, marginBottom: 2, fontWeight: 600 } }, meta.label),
              h('div', { style: { fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-word', opacity: 0.92 } }, entry.text))
          })))
    }

    function Drawer(props) {
      const { item, detail, onClose, onDelete, onOpen } = props
      const [note, setNote] = React.useState('')
      if (item === null) return null
      const d = detail
      const copyId = async () => {
        try {
          await navigator.clipboard.writeText(item.id)
          setNote('已复制')
          setTimeout(() => setNote(''), 1500)
        } catch {
          setNote('复制失败，请手动选择')
        }
      }
      const reveal = async () => {
        try {
          await request(actionPath(), { action: 'reveal', id: item.id })
        } catch (error) {
          setNote(`打开失败：${error.message}`)
        }
      }
      return h('div', {
        style: {
          position: 'absolute', top: 0, right: 0, bottom: 0, width: 340, maxWidth: '92%',
          background: 'var(--dsh-surface, rgba(28,28,32,0.98))', borderLeft: '1px solid rgba(127,127,127,0.25)',
          boxShadow: '-12px 0 24px rgba(0,0,0,0.28)', padding: '12px 14px', overflow: 'auto', zIndex: 5,
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('div', { style: { fontSize: 13, fontWeight: 600 } }, zh.detailTitle),
          h('button', { type: 'button', onClick: onClose, style: { marginLeft: 'auto', ...btnSmall } }, zh.close)),
        h('div', { style: { fontSize: 13, fontWeight: 500, margin: '8px 0 2px', wordBreak: 'break-word' } }, item.title || item.label || (item.empty ? zh.blank : zh.noTitle)),
        h('div', { style: { fontSize: 11, opacity: 0.6, wordBreak: 'break-all', marginBottom: 10 } }, item.id),
        h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 } },
          h('button', { type: 'button', onClick: () => onOpen(item.id), style: btnSmall }, zh.openSession),
          h('button', { type: 'button', onClick: reveal, style: btnSmall }, zh.revealFolder),
          h('button', { type: 'button', onClick: copyId, style: btnSmall }, zh.copyId),
          h('button', { type: 'button', onClick: () => onDelete(item), style: danger }, zh.deleteOne)),
        note === '' ? null : h('div', { style: { fontSize: 11, opacity: 0.75, marginBottom: 8 } }, note),
        d === null ? h('div', { style: { fontSize: 12, opacity: 0.6 } }, zh.noDetail) : null,
        d !== null && d.ok !== true ? h('div', { style: { fontSize: 12, color: '#c43e3e' } }, `${zh.detailFailed}：${d.error}`) : null,
        d !== null && d.ok === true ? h('div', {},
          h(Field, { label: zh.id, value: d.id }),
          h(Field, { label: zh.path, value: d.path }),
          h(Field, { label: zh.createdAt, value: formatDate(d.createdAt) }),
          h(Field, { label: zh.modified, value: formatDate(d.modified) }),
          h(Field, { label: zh.size, value: formatSize(d.size) }),
          h(Field, { label: zh.cwd, value: d.cwd || '-' }),
          h(Field, { label: zh.origin, value: d.origin || '-' }),
          d.parentSession === '' ? null : h(Field, { label: zh.parent, value: d.parentSession }),
          d.label === '' ? null : h(Field, { label: zh.label, value: d.label }),
          h(Field, { label: zh.version, value: d.version ?? '-' }),
          h(Field, { label: zh.counts, value: Object.entries(d.counts).map(([key, value]) => `${key}×${value}`).join('  ') }),
          d.models.length > 0 ? h(Field, { label: zh.models, value: d.models.join('、') }) : null,
          d.tools.length > 0 ? h(Field, { label: zh.tools, value: d.tools.join('、') }) : null,
          h(PreviewBlock, { preview: d.preview, failed: Boolean(d.error) }),
          d.prompts.length > 0 ? h('div', { style: { marginTop: 8 } },
            h('div', { style: { fontSize: 12, opacity: 0.6, marginBottom: 4 } }, zh.prompts),
            ...d.prompts.map((prompt, index) => h('div', {
              key: index,
              style: { fontSize: 12, padding: '6px 8px', borderRadius: 6, background: 'rgba(127,127,127,0.10)', marginBottom: 4, whiteSpace: 'pre-wrap' },
            }, prompt))) : null) : null)
    }

    function Panel(props) {
      const [state, setState] = React.useState({ status: 'loading', data: null, error: '' })
      const [query, setQuery] = React.useState('')
      const [workspace, setWorkspace] = React.useState('')
      const [kind, setKind] = React.useState('')
      const [archived, setArchived] = React.useState('')
      const [range, setRange] = React.useState('')
      const [sort, setSort] = React.useState({ key: 'modified', dir: 'desc' })
      const [selected, setSelected] = React.useState(null)
      const [detail, setDetail] = React.useState(null)
      const [picked, setPicked] = React.useState([])
      const [confirm, setConfirm] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [tab, setTab] = React.useState('list')
      const [trash, setTrash] = React.useState({ status: 'idle', data: null, error: '' })
      const [note, setNote] = React.useState('')

      const flashTimer = React.useRef({ timer: null })
      const flash = (text, ms = 5000) => {
        setNote(text)
        // one timer at a time: otherwise an older timeout clears the newer note
        if (flashTimer.current.timer !== null) clearTimeout(flashTimer.current.timer)
        flashTimer.current.timer = setTimeout(() => { setNote(''); flashTimer.current.timer = null }, ms)
      }
      React.useEffect(() => () => {
        if (flashTimer.current.timer !== null) clearTimeout(flashTimer.current.timer)
      }, [])

      const run = React.useCallback(async () => {
        setState({ status: 'loading', data: null, error: '' })
        try {
          const body = await request(scanPath())
          setState({ status: 'done', data: body, error: '' })
        } catch (error) {
          setState({ status: 'failed', data: null, error: String(error?.message ?? error) })
        }
      }, [])

      const loadTrash = React.useCallback(async () => {
        setTrash({ status: 'loading', data: null, error: '' })
        try {
          const body = await request(actionPath(), { action: 'trashList' })
          setTrash({ status: 'done', data: body, error: '' })
        } catch (error) {
          setTrash({ status: 'failed', data: null, error: String(error?.message ?? error) })
        }
      }, [])

      React.useEffect(() => { void run() }, [run])
      React.useEffect(() => { if (tab === 'trash') void loadTrash() }, [tab, loadTrash])

      React.useEffect(() => {
        if (selected === null) { setDetail(null); return undefined }
        let live = true
        setDetail(null)
        request(actionPath(), { action: 'detail', id: selected.id })
          .then((body) => { if (live) setDetail(body) })
          .catch((error) => { if (live) setDetail({ ok: false, error: String(error?.message ?? error) }) })
        return () => { live = false }
      }, [selected])

      const sessions = state.data?.sessions ?? []

      const workspaces = React.useMemo(() => {
        const seen = new Set()
        for (const item of sessions) if (item.workspaceTitle) seen.add(item.workspaceTitle)
        return [...seen].sort((a, b) => a.localeCompare(b, 'zh'))
      }, [sessions])
      const kinds = React.useMemo(() => [...new Set(sessions.map((item) => item.kind))].sort(), [sessions])

      const shown = React.useMemo(() => {
        const needle = query.trim().toLowerCase()
        const now = Date.now()
        const day = 24 * 60 * 60 * 1000
        const limits = { '7': 7 * day, '30': 30 * day, '90': 90 * day }
        return sessions
          .filter((item) => {
            if (workspace && item.workspaceTitle !== workspace) return false
            if (kind && item.kind !== kind) return false
            if (archived === 'yes' && item.archived !== true) return false
            if (archived === 'no' && item.archived === true) return false
            if (range === 'older') { if (now - item.modified <= 90 * day) return false }
            else if (range && limits[range] !== undefined) { if (now - item.modified > limits[range]) return false }
            if (!needle) return true
            // missing fields must not contribute the literal text "undefined"
            return [item.title, item.label, item.workspaceTitle, item.workspace, item.id].filter(Boolean).join(' ').toLowerCase().includes(needle)
          })
          .sort((a, b) => {
            const sign = sort.dir === 'asc' ? 1 : -1
            const left = a[sort.key]
            const right = b[sort.key]
            if (typeof left === 'string' || typeof right === 'string') {
              return String(left ?? '').localeCompare(String(right ?? ''), 'zh') * sign
            }
            return ((left ?? 0) - (right ?? 0)) * sign
          })
      }, [sessions, query, workspace, kind, archived, range, sort])

      const summary = React.useMemo(() => {
        const byKind = new Map()
        for (const item of shown) byKind.set(item.kind, (byKind.get(item.kind) ?? 0) + item.size)
        const totalBytes = shown.reduce((sum, item) => sum + item.size, 0) || 1
        return [...byKind.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([name, size]) => ({ name, size, share: size / totalBytes }))
      }, [shown])

      const toggleSort = (key) => setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'title' || key === 'workspaceTitle' || key === 'kind' ? 'asc' : 'desc' }))

      const exportCsv = async () => {
        setBusy(true)
        try {
          const body = await request(actionPath(), { action: 'export' })
          flash(`已导出 ${body.rows} 行到 ${body.path}`, 7000)
        } catch (error) {
          flash(`导出失败：${error.message}`)
        } finally {
          setBusy(false)
        }
      }

      const copyList = async () => {
        const text = shown.map((item) => `${item.id}\t${item.title || item.label || ''}\t${item.workspaceTitle || item.workspace}`).join('\n')
        try {
          await navigator.clipboard.writeText(text)
          flash(`已复制 ${shown.length} 行到剪贴板`)
        } catch {
          flash('复制失败，请改用导出 CSV')
        }
      }

      const openSession = (id) => {
        const ws = props?.uiWorkspace
        const opener = ['openSession', 'openWorkspaceSession', 'selectSession']
          .map((method) => (ws && typeof ws[method] === 'function' ? ws[method] : null))
          .find((fn) => fn !== null)
        if (opener !== null) {
          Promise.resolve(opener.call(ws, id)).catch((error) => flash(`打开失败：${error.message}`))
          return
        }
        flash('当前版本不支持直接打开，请用「打开所在文件夹」')
      }

      const togglePick = (id) => setPicked((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))

      const askDelete = (items) => {
        if (!items || items.length === 0) return
        setConfirm({ items, mode: 'trash' })
      }

      const doDelete = async (token) => {
        if (!confirm) return
        setBusy(true)
        try {
          const body = await request(actionPath(), { action: 'trash', ids: confirm.items.map((item) => item.id) })
          const warn = body.index && body.index.ok !== true ? `（${zh.indexWarn}：${body.index.error}）` : ''
          flash(`${zh.deletedOk} ${body.moved} 个${warn}`, 7000)
          setConfirm(null)
          setPicked([])
          setSelected(null)
          await run()
          await refreshClientList()
        } catch (error) {
          flash(`删除失败：${error.message}`)
        } finally {
          setBusy(false)
        }
      }

      const doPurge = async (token) => {
        setBusy(true)
        try {
          const body = await request(actionPath(), { action: 'purge', ids: confirm.items.map((item) => item.id), confirm: token })
          flash(`${zh.purgedOk} ${body.purged} 个`, 6000)
          setConfirm(null)
          await loadTrash()
          await refreshClientList()
        } catch (error) {
          flash(`清除失败：${error.message}`)
        } finally {
          setBusy(false)
        }
      }

      const doRestore = async (ids) => {
        setBusy(true)
        try {
          const body = await request(actionPath(), { action: 'restore', ids })
          flash(`${zh.restoredOk} ${body.restored} 个`, 6000)
          await loadTrash()
          await run()
          await refreshClientList()
        } catch (error) {
          flash(`恢复失败：${error.message}`)
        } finally {
          setBusy(false)
        }
      }

      // 右击菜单：会话列表每一行右键都能出「删除会话」。菜单用 fixed 定位，
      // 这样列表容器的 overflow 不会把它裁掉。
      const [menu, setMenu] = React.useState(null)

      React.useEffect(() => {
        if (menu === null) return undefined
        const close = () => setMenu(null)
        const onKey = (event) => { if (event.key === 'Escape') close() }
        window.addEventListener('click', close)
        window.addEventListener('contextmenu', close)
        window.addEventListener('scroll', close, true)
        window.addEventListener('keydown', onKey)
        window.addEventListener('resize', close)
        return () => {
          window.removeEventListener('click', close)
          window.removeEventListener('contextmenu', close)
          window.removeEventListener('scroll', close, true)
          window.removeEventListener('keydown', onKey)
          window.removeEventListener('resize', close)
        }
      }, [menu])

      const openMenu = (event, item) => {
        event.preventDefault()
        event.stopPropagation()
        // 贴着窗口右/下边缘时往回收，免得菜单跑到屏幕外
        const width = 176
        const height = 168
        const x = Math.max(8, Math.min(event.clientX, (window.innerWidth || 1024) - width - 8))
        const y = Math.max(8, Math.min(event.clientY, (window.innerHeight || 768) - height - 8))
        setMenu({ x, y, item })
      }

      const copyItemId = async (item) => {
        try {
          await navigator.clipboard.writeText(item.id)
          flash('已复制会话 ID', 2500)
        } catch {
          flash('复制失败，请打开详情手动选择')
        }
      }

      const revealItem = async (item) => {
        try {
          await request(actionPath(), { action: 'reveal', id: item.id })
        } catch (error) {
          flash(`打开失败：${error.message}`)
        }
      }

      const menuItem = (label, run, danger = false) => h('button', {
        type: 'button',
        onClick: (event) => { event.stopPropagation(); setMenu(null); run() },
        style: {
          display: 'block', width: '100%', textAlign: 'left', padding: '6px 9px', margin: 0,
          fontSize: 13, border: 'none', borderRadius: 5, background: 'transparent', cursor: 'pointer',
          color: danger ? '#e2564d' : 'inherit',
        },
      }, label)

      const contextMenu = menu === null ? null : h('div', {
        style: {
          position: 'fixed', left: menu.x, top: menu.y, zIndex: 9999, minWidth: 176, padding: 4,
          background: 'var(--dsh-surface, rgba(28,28,32,0.98))',
          border: '1px solid rgba(127,127,127,0.3)', borderRadius: 8,
          boxShadow: '0 10px 26px rgba(0,0,0,0.38)', fontSize: 13,
        },
        onClick: (event) => event.stopPropagation(),
        onContextMenu: (event) => { event.preventDefault(); event.stopPropagation() },
      },
        h('div', {
          style: { padding: '4px 9px 6px', fontSize: 11, opacity: 0.55, maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
          title: menu.item.title || menu.item.label || menu.item.id,
        }, menu.item.title || menu.item.label || shortId(menu.item.id)),
        menuItem(zh.detailTitle, () => setSelected(menu.item)),
        menuItem(zh.menuOpenFolder, () => void revealItem(menu.item)),
        menuItem(zh.menuCopyId, () => void copyItemId(menu.item)),
        h('div', { style: { height: 1, margin: '4px 2px', background: 'rgba(127,127,127,0.22)' } }),
        menuItem(zh.menuDelete, () => askDelete([menu.item]), true))

      const header = h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' } },
        h('div', { style: { fontSize: 15, fontWeight: 600, marginRight: 4 } }, zh.title),
        h('div', { style: { display: 'flex', gap: 2, padding: 2, borderRadius: 7, background: 'rgba(127,127,127,0.12)' } },
          h('button', { type: 'button', onClick: () => setTab('list'), style: { ...btnSmall, border: 'none', background: tab === 'list' ? 'rgba(127,127,127,0.25)' : 'transparent', opacity: tab === 'list' ? 1 : 0.65 } }, zh.listTab),
          h('button', { type: 'button', onClick: () => setTab('trash'), style: { ...btnSmall, border: 'none', background: tab === 'trash' ? 'rgba(127,127,127,0.25)' : 'transparent', opacity: tab === 'trash' ? 1 : 0.65 } }, zh.trashTab)),
        note === '' ? null : h('div', { style: { fontSize: 11, opacity: 0.7, maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, note),
        h('button', {
          type: 'button', onClick: () => void exportCsv(), disabled: busy,
          style: { marginLeft: 'auto', ...btn },
        }, busy ? zh.exporting : zh.export),
        h('button', { type: 'button', onClick: () => void copyList(), style: btn }, zh.copyList),
        h('button', {
          type: 'button', onClick: () => void run(), disabled: state.status === 'loading',
          style: btn,
        }, state.status === 'loading' ? zh.scanning : zh.scan))

      if (tab === 'trash') {
        const data = trash.data
        const entries = data?.entries ?? []
        return h('div', {
          style: { position: 'relative', padding: '14px 16px 8px', height: '100%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column' },
          'data-mrbisnb-session-cleaner': '',
        },
          header,
          h('div', { style: { fontSize: 12, opacity: 0.65, marginTop: 2 } }, zh.trashNote),
          h('div', { style: { display: 'flex', gap: 10, margin: '10px 0' } },
            h(Stat, { label: zh.trashTab, value: entries.length }),
            h(Stat, { label: zh.size, value: formatSize(data?.bytes ?? 0) })),
          h('div', { style: { display: 'flex', gap: 8, marginBottom: 8 } },
            h('button', {
              type: 'button', disabled: busy || entries.length === 0,
              onClick: () => void doRestore(entries.map((entry) => entry.id)),
              style: btn,
            }, `全部恢复（${entries.length}）`),
            h('button', {
              type: 'button', disabled: busy || entries.length === 0,
              onClick: () => entries.length > 0 && setConfirm({ items: entries, mode: 'purge' }),
              style: { ...btn, color: '#e2564d', border: '1px solid rgba(226,86,77,0.5)' },
            }, zh.purgeAll)),
          h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto' } },
            trash.status === 'loading' ? h('div', { style: { fontSize: 12, opacity: 0.6, padding: 10 } }, zh.loading) : null,
            trash.status === 'failed' ? h('div', { style: { fontSize: 12, color: '#c43e3e', padding: 10 } }, `${zh.failed}：${trash.error}`) : null,
            entries.length === 0 && trash.status === 'done' ? h('div', { style: { fontSize: 13, opacity: 0.6, padding: '18px 10px' } }, zh.trashEmpty) : null,
            ...entries.map((entry) => h('div', {
              key: `${entry.batch}/${entry.id}`,
              style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 78px 132px', alignItems: 'center', padding: '6px 0', borderBottom: '1px solid rgba(127,127,127,0.13)' },
            },
              h('div', { style: { minWidth: 0 } },
                h('div', { style: { fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, entry.title || entry.id),
                h('div', { style: { fontSize: 11, opacity: 0.55, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${entry.workspace || '未知工作区'} · ${entry.batch}`)),
              h('div', { style: { fontSize: 12, opacity: 0.7, textAlign: 'right' } }, formatSize(entry.size)),
              h('div', { style: { display: 'flex', gap: 6, justifyContent: 'flex-end' } },
                h('button', { type: 'button', disabled: busy, onClick: () => void doRestore([entry.id]), style: btnSmall }, zh.restore),
                h('button', { type: 'button', disabled: busy, onClick: () => setConfirm({ items: [entry], mode: 'purge' }), style: danger }, zh.purge))))),
          confirm === null ? null : h(ConfirmSheet, {
            items: confirm.items, mode: confirm.mode, busy,
            onCancel: () => setConfirm(null),
            onConfirm: (token) => (confirm.mode === 'purge' ? void doPurge(token) : void doDelete(token)),
          }))
      }

      if (state.status === 'loading') {
        return h('div', { style: { padding: '14px 16px' } }, header,
          h('div', { style: { fontSize: 12, opacity: 0.7, marginTop: 12 } }, zh.loading))
      }
      if (state.status === 'failed') {
        return h('div', { style: { padding: '14px 16px' } }, header,
          h('div', { style: { color: '#c43e3e', fontSize: 13, marginTop: 10 } }, `${zh.failed}：${state.error}`))
      }

      const data = state.data
      const stats = h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap', margin: '10px 0 10px' } },
        h(Stat, { label: zh.total, value: data.total }),
        h(Stat, { label: zh.shown, value: shown.length }),
        h(Stat, { label: zh.size, value: `${data.megabytes} MB` }),
        h(Stat, { label: zh.workspaces, value: data.workspacesOnDisk ?? data.workspaces }),
        h(Stat, { label: zh.archived, value: data.archivedCount }))

      const bar = summary.map((entry) => h('div', { key: entry.name, style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, marginBottom: 3 } },
        h('div', { style: { width: 54, opacity: 0.7 } }, entry.name),
        h('div', { style: { flex: 1, height: 6, borderRadius: 3, background: 'rgba(127,127,127,0.16)', overflow: 'hidden' } },
          h('div', { style: { width: `${Math.max(2, Math.round(entry.share * 100))}%`, height: '100%', background: 'rgba(120,160,255,0.75)' } })),
        h('div', { style: { width: 62, textAlign: 'right', opacity: 0.7 } }, formatSize(entry.size))))

      const selectStyle = { flexShrink: 0, maxWidth: 118, padding: '4px 6px', borderRadius: 6, fontSize: 12, background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,0.35)' }
      const picker = (value, onChange, options, placeholder) => h('select', { value, onChange: (event) => onChange(event.target.value), style: selectStyle },
        h('option', { value: '' }, placeholder),
        ...options.map((option) => h('option', {
          key: typeof option === 'string' ? option : option.value,
          value: typeof option === 'string' ? option : option.value,
        }, typeof option === 'string' ? option : option.label)))

      const pickedItems = picked.map((id) => sessions.find((item) => item.id === id)).filter(Boolean)

      const toolbar = h('div', { style: { display: 'flex', gap: 6, rowGap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 } },
        h('input', {
          value: query,
          onChange: (event) => setQuery(event.target.value),
          placeholder: zh.search,
          style: { flex: '1 1 150px', minWidth: 110, padding: '5px 9px', borderRadius: 6, fontSize: 12, background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,0.35)' },
        }),
        picked.length === 0 ? null : h('button', {
          type: 'button',
          onClick: () => askDelete(pickedItems),
          style: { ...btnSmall, color: '#e2564d', border: '1px solid rgba(226,86,77,0.5)' },
        }, `${zh.deletePicked}（${picked.length}）`),
        picker(workspace, setWorkspace, workspaces, zh.allWorkspaces),
        picker(kind, setKind, kinds, zh.allKinds),
        picker(archived, setArchived, [{ value: 'no', label: zh.stateLive }, { value: 'yes', label: zh.stateArchived }], zh.allStates),
        picker(range, setRange, [
          { value: '7', label: zh.last7 },
          { value: '30', label: zh.last30 },
          { value: '90', label: zh.last90 },
          { value: 'older', label: zh.older },
        ], zh.allTime))

      const sortArrow = (key) => (sort.key === key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : '')
      const headCell = (key, label, align) => h('div', {
        onClick: key === null ? undefined : () => toggleSort(key),
        style: { ...cell, textAlign: align ?? 'left', cursor: key === null ? 'default' : 'pointer', userSelect: 'none' },
      }, label)

      const allShownPicked = shown.length > 0 && shown.every((item) => picked.includes(item.id))
      const head = h('div', {
        style: {
          display: 'grid', gridTemplateColumns: GRID, padding: '6px 0', fontSize: 12, fontWeight: 600, opacity: 0.7,
          borderBottom: '1px solid rgba(127,127,127,0.28)',
        },
      },
        h('div', { style: { ...cell, padding: '0 0 0 6px' } },
          h('input', {
            type: 'checkbox', checked: allShownPicked,
            onChange: () => setPicked(allShownPicked ? [] : shown.map((item) => item.id)),
          })),
        headCell('title', zh.colTitle + sortArrow('title')),
        headCell('workspaceTitle', zh.colWorkspace + sortArrow('workspaceTitle')),
        headCell('kind', zh.colKind + sortArrow('kind')),
        headCell('size', zh.colSize + sortArrow('size'), 'right'),
        headCell('modified', zh.colTime + sortArrow('modified'), 'right'))

      const rows = shown.map((item) => h('div', {
        key: `${item.workspace}/${item.id}`,
        title: item.id,
        onClick: () => setSelected(item),
        onContextMenu: (event) => openMenu(event, item),
        style: {
          display: 'grid', gridTemplateColumns: GRID, fontSize: 13, cursor: 'pointer',
          borderBottom: '1px solid rgba(127,127,127,0.13)',
          background: selected !== null && selected.id === item.id ? 'rgba(120,160,255,0.14)' : 'transparent',
        },
      },
        h('div', { style: { ...cell, padding: '0 0 0 6px', display: 'flex', alignItems: 'center' } },
          h('input', {
            type: 'checkbox', checked: picked.includes(item.id),
            onClick: (event) => event.stopPropagation(),
            onChange: () => togglePick(item.id),
          })),
        h('div', { style: { ...cell, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 } },
            item.title || item.label || `${item.empty ? zh.blank : zh.noTitle} ${shortId(item.id)}`),
          item.archived ? h('span', {
            style: { fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'rgba(127,127,127,0.22)', opacity: 0.85, flexShrink: 0 },
          }, zh.tagArchived) : null),
        h('div', { style: { ...cell, opacity: 0.8 } }, item.workspaceTitle || item.workspace),
        h('div', { style: { ...cell, opacity: 0.7 } }, item.kind),
        h('div', { style: { ...cell, textAlign: 'right', opacity: 0.7 } }, formatSize(item.size)),
        h('div', { style: { ...cell, textAlign: 'right', opacity: 0.7 } }, formatTime(item.modified))))

      return h('div', {
        style: { position: 'relative', padding: '14px 16px 8px', height: '100%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column' },
        'data-mrbisnb-session-cleaner': '',
      },
        header,
        h('div', { style: { fontSize: 12, opacity: 0.65, marginTop: 2 } }, zh.intro),
        data.compat && (data.compat.roots === 0 || data.compat.indexOk === false || data.compat.zstd === false)
          ? h('div', {
              style: { marginTop: 6, padding: '6px 9px', borderRadius: 7, fontSize: 11, background: 'rgba(226,86,77,0.12)', color: '#e2564d' },
            }, [
              data.compat.roots === 0 ? '没找到会话目录，可能这个版本的客户端把数据放在别处' : '',
              data.compat.indexOk === false ? '工作区索引读不出来，工作区名会退回目录名' : '',
              data.compat.zstd === false ? '当前运行时缺少 zstd 解码，标题可能显示不出来（不影响大小与删除）' : '',
            ].filter(Boolean).join('；'))
          : null,
        stats,
        h('div', { style: { marginBottom: 8 } }, bar),
        toolbar,
        h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', paddingRight: 4 } },
          head,
          rows.length > 0 ? rows : h('div', { style: { padding: '18px 10px', fontSize: 13, opacity: 0.6 } }, zh.empty)),
        h('div', {
          style: { fontSize: 10, opacity: 0.45, paddingTop: 4, borderTop: '1px solid rgba(127,127,127,0.16)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
          title: data.compat?.dshHome ?? '',
        }, compatLine(data.compat)),
        h(Drawer, {
          item: selected,
          detail,
          onClose: () => setSelected(null),
          onOpen: openSession,
          onDelete: (item) => askDelete([item]),
        }),
        confirm === null ? null : h(ConfirmSheet, {
          items: confirm.items, mode: confirm.mode, busy,
          onCancel: () => setConfirm(null),
          onConfirm: (token) => (confirm.mode === 'purge' ? void doPurge(token) : void doDelete(token)),
        }),
        contextMenu)
    }

    const Icon = (props) => h('span', { style: { fontSize: props?.size ?? 16 } }, '🧹')

    // The loader takes an array of service names only: anything listed must
    // exist or the plugin stays pending forever, and an object form is read as
    // two services literally called "required" and "optional". Only `slots` is
    // mandatory; locale and uiWorkspace are resolved softly below.
    const inject = ['slots']

    /** Read a soft dependency, whether the loader exposes it or not. */
    function service(ctx, name) {
      try {
        const direct = ctx[name]
        if (direct !== undefined && direct !== null) return direct
      } catch { /* not provided by this build */ }
      try {
        if (typeof ctx.get === 'function') return ctx.get(name)
      } catch { /* not provided by this build */ }
      return undefined
    }

    /**
     * Slot names and locale APIs differ between harness builds. Every mount is
     * attempted in a list of known names and the first that sticks wins, so the
     * same bundle works on older and newer clients instead of failing to load.
     *
     * `locale` is declared on a registration on demand: since DSH 0.3 the slot
     * registry refuses to render an entry whose dictionary namespace was never
     * installed, and the locale face itself is now an optional plugin package.
     * A build without it therefore gets no `locale` key at all.
     */
    function mountPanel(ctx, localeKey) {
      const names = ['main', 'main.panel', 'workspace.main']
      for (const name of names) {
        try {
          const options = { name, key: PANEL_ID }
          if (localeKey !== undefined) options.locale = localeKey
          ctx.slots.inject(name, () =>
            ctx.slots.register(options, () =>
              h(Panel, { uiWorkspace: service(ctx, 'uiWorkspace') })))
          return name
        } catch { /* try the next slot name */ }
      }
      return null
    }

    function mountSidebar(ctx, label, localeKey) {
      const names = ['sidebar.panellist', 'sidebar.panels', 'sidebar']
      for (const name of names) {
        try {
          const options = { name, id: PANEL_ID, order: 60, label }
          if (localeKey !== undefined) options.locale = localeKey
          ctx.slots.inject(name, () =>
            ctx.slots.register(options, (props) => h(Icon, { size: props?.size })))
          return name
        } catch { /* try the next slot name */ }
      }
      return null
    }

    /** A one-off toast: the slot contract has no notification service to use. */
    function toast(text) {
      try {
        const node = document.createElement('div')
        node.textContent = text
        node.style.cssText = [
          'position:fixed', 'left:50%', 'bottom:24px', 'transform:translateX(-50%)',
          'z-index:2147483647', 'padding:8px 14px', 'border-radius:8px', 'font-size:13px',
          'background:rgba(28,28,32,0.96)', 'color:#fff', 'box-shadow:0 8px 24px rgba(0,0,0,0.35)',
          'pointer-events:none', 'max-width:70vw', 'overflow:hidden', 'text-overflow:ellipsis', 'white-space:nowrap',
        ].join(';')
        document.body.appendChild(node)
        setTimeout(() => node.remove(), 2600)
      } catch { /* no dom, nothing to show */ }
    }

    /**
     * 「删除会话」条目，挂在客户端自己的会话右键菜单里
     * （`sidebar.workspaces.session.menu.item`，旧式 React 条目位）。
     *
     * 这个位置拿得到 `sessionId`、`displayTitle` 和用于收起菜单的
     * `useMenuOpenState`，所以不需要去猜 DOM。删除走的还是插件自己的回收站
     * 流程，删错了能从面板里恢复。
     */
    const SessionMenuDelete = (props) => {
      let closeMenu = null
      try {
        const opener = props?.useMenuOpenState
        if (typeof opener === 'function') {
          const state = opener()
          if (Array.isArray(state) && typeof state[1] === 'function') closeMenu = state[1]
        }
      } catch { /* contract changed: the entry still works, menu just stays open */ }

      const [busy, setBusy] = React.useState(false)
      // 两段式确认：第一次点变成「确认删除？」，4 秒内再点才真删。不用
      // window.confirm，免得在客户端里弹一个和界面不搭的系统对话框。
      const [armed, setArmed] = React.useState(false)

      React.useEffect(() => {
        if (!armed) return undefined
        const timer = setTimeout(() => setArmed(false), 4000)
        return () => clearTimeout(timer)
      }, [armed])

      const onClick = async (event) => {
        event?.stopPropagation?.()
        const id = props?.sessionId
        if (typeof id !== 'string' || id === '' || busy) return
        if (!armed) {
          setArmed(true)
          return
        }
        const title = typeof props?.displayTitle === 'string' ? props.displayTitle : ''
        setArmed(false)
        setBusy(true)
        try {
          const body = await request(actionPath(), { action: 'trash', ids: [id] })
          if (body.ok !== true) throw new Error(body.error ?? '删除失败')
          toast(`已移入回收站：${title || id}`)
          if (closeMenu !== null) closeMenu(false)
          await refreshClientList()
        } catch (error) {
          toast(`删除失败：${error.message}`)
        } finally {
          setBusy(false)
        }
      }

      return h('button', {
        type: 'button',
        role: 'menuitem',
        onClick,
        disabled: busy,
        title: typeof props?.sessionId === 'string' ? props.sessionId : '',
        style: {
          display: 'block', width: '100%', textAlign: 'left', boxSizing: 'border-box',
          padding: '8px 10px 6px', margin: '2px 0 0', fontSize: 13, border: 'none',
          borderTop: '1px solid rgba(127,127,127,0.18)', background: 'transparent',
          color: '#e2564d', cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1,
        },
      }, busy ? '删除中…' : armed ? '确认删除？再点一次' : '删除会话')
    }

    function mountSessionMenu(ctx, localeKey) {
      const name = 'sidebar.workspaces.session.menu.item'
      try {
        const options = { name, id: `${PANEL_ID}.delete-session`, order: 620 }
        if (localeKey !== undefined) options.locale = localeKey
        ctx.slots.inject(name, () => ctx.slots.register(options, (props) => h(SessionMenuDelete, props ?? {})))
        return name
      } catch {
        return null
      }
    }

    /**
     * 渲染端的会话列表服务：真正的 `refresh()` 在这里（宿主那侧的 `sessions`
     * 是会话运行时，没有重载列表的能力）。cordis 只把写进 `inject` 的服务
     * 暴露出来，所以用 `ctx.inject(['sessions'], cb)` 拿——有就用，没有不影响加载。
     */
    let clientSessions = null

    function bindClientSessions(ctx) {
      try {
        if (typeof ctx.inject !== 'function') return
        ctx.inject(['sessions'], (inner) => {
          try {
            const service = inner.sessions
            if (service !== null && typeof service === 'object') clientSessions = service
          } catch { /* service collapsed */ }
        })
      } catch { /* older cordis */ }
    }

    async function refreshClientList() {
      const service = clientSessions
      if (service === null) return { ok: false, reason: 'no-sessions-service' }
      if (typeof service.refresh !== 'function') return { ok: false, reason: 'no-refresh' }
      try {
        await service.refresh()
        return { ok: true }
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    }

    function apply(ctx) {
      bindClientSessions(ctx)
      const locale = service(ctx, 'locale')
      const hasLocale = locale !== undefined && locale !== null && typeof locale.bind === 'function'
      const t = hasLocale ? locale.bind(NS) : (key) => zh[key] ?? key
      const localeKey = hasLocale ? NS : undefined
      const label = () => t('title')
      if (hasLocale) {
        try { ctx.effect(() => locale.register(NS, { zh }), 'mrbisnb-session-cleaner: dictionary') } catch { /* older locale api */ }
      }

      let panel = null
      let sidebar = null
      let sessionMenu = null
      let failure = null
      try {
        panel = mountPanel(ctx, localeKey)
        sidebar = mountSidebar(ctx, label, localeKey)
        sessionMenu = mountSessionMenu(ctx, localeKey)
      } catch (error) {
        failure = String(error?.message ?? error)
      }

      // 客户端这边也把可见的服务摸一遍：宿主重载列表的能力可能挂在渲染端。
      const diagnostics = (() => {
        try {
          const names = ['sessions', 'sessionRuntime', 'sessionController', 'sessionList', 'workspace', 'uiWorkspace']
          const probes = {}
          for (const name of names) {
            let value
            try {
              value = typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
              if (value === undefined || value === null) value = ctx[name]
            } catch { value = undefined }
            if (value === undefined || value === null) { probes[name] = null; continue }
            let methods = []
            try { methods = Object.keys(value).slice(0, 30) } catch { methods = [] }
            probes[name] = { type: typeof value, methods }
          }
          return { keys: Object.keys(ctx).slice(0, 80), probes }
        } catch {
          return null
        }
      })()

      // Tell the host what actually mounted. A panel that never appears is the
      // hardest failure to report from the client side: without this the only
      // symptom is an empty sidebar and nothing in any log.
      try {
        const slots = (() => {
          try {
            const registry = ctx.slots
            if (typeof registry?.keys === 'function') return [...registry.keys()]
            if (Array.isArray(registry?.names)) return registry.names
            return []
          } catch { return [] }
        })()
        Promise.resolve(request(actionPath(), { action: 'mount', panel, sidebar, sessionMenu, slots, diagnostics, error: failure })).catch(() => {})
        // 服务是异步就绪的：晚两秒再报一次，记下渲染端到底有没有拿到会话列表服务。
        setTimeout(() => {
          const late = {
            at: new Date().toISOString(),
            sessionsBound: clientSessions !== null,
            hasRefresh: typeof clientSessions?.refresh === 'function',
            hasRefreshProjections: typeof clientSessions?.refreshProjections === 'function',
            keys: (() => { try { return clientSessions === null ? null : Object.keys(clientSessions).slice(0, 40) } catch { return null } })(),
          }
          Promise.resolve(request(actionPath(), { action: 'mount', panel, sidebar, sessionMenu, slots, diagnostics: late, error: failure })).catch(() => {})
        }, 2000)
      } catch { /* diagnostics only */ }
    }

    const module = { exports: {} }
    module.exports.apply = apply
    module.exports.inject = inject
    module.exports.PANEL_ID = PANEL_ID
    return module.exports
  },
})