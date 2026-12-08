/**
 * Host half of the session manager.
 *
 * Compatibility is the point of this file: the same build has to run on older
 * and newer DeepSeek Harness builds, so every dependency is discovered at
 * runtime instead of assumed —
 *
 *   • data root      DSH_HOME env → %USERPROFILE%\.dsh → %APPDATA%\@deepseek-ai
 *   • session file   session.v4.jsonl.zstd, older v1–v5, plain .jsonl, .gz, .json
 *   • compression    node:zlib zstd → gunzip → utf8, with a reported capability
 *   • workspace index tables.workspaces (v2), a bare array, or a flat map
 *   • fetch routes   requestBody / body / no option at all
 *
 * Everything is read-only except the delete path, which stages sessions in
 * ~/.dsh/session-trash and needs the DELETE token to remove them for good.
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFile } from 'node:child_process'

export const name = 'session-cleaner'

/** The connection service owns the /api fence and the fetch bridge. */
export const inject = ['connection']

const SCAN_PATH = '/api/dsh-session-cleaner/scan'
const ACTION_PATH = '/api/dsh-session-cleaner/action'

const HOME = process.env.USERPROFILE ?? process.env.HOME ?? ''
const APPDATA = process.env.APPDATA ?? path.join(HOME, 'AppData', 'Roaming')
const DSH_HOME = process.env.DSH_HOME && process.env.DSH_HOME !== ''
  ? process.env.DSH_HOME
  : path.join(HOME, '.dsh')
const TRASH_ROOT = path.join(DSH_HOME, 'session-trash')
const CACHE_DIR = path.join(DSH_HOME, 'storages', 'dsh-session-cleaner')
const CACHE_FILE = path.join(CACHE_DIR, 'titles.json')
const EXPORT_DIR = process.env.DSH_SESSION_EXPORT_DIR && process.env.DSH_SESSION_EXPORT_DIR !== ''
  ? process.env.DSH_SESSION_EXPORT_DIR
  : fs.existsSync(path.join(HOME, 'Downloads'))
    ? path.join(HOME, 'Downloads')
    : HOME

/** Permanent deletion must carry this exact token, so nothing can be wiped by accident. */
const PURGE_TOKEN = 'DELETE'

/** Only the head of a session file is decoded; the first user turn is near it. */
const HEAD_BYTES = 192 * 1024
/** Detail reads the whole file but stops decompressing past this many bytes. */
const DETAIL_BYTES = 24 * 1024 * 1024
const MAX_REQUEST_BYTES = 256 * 1024

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' },
})

const exists = (target) => {
  try { return fs.existsSync(target) } catch { return false }
}

/** Every place a session tree has lived across builds, oldest layout included. */
function sessionRoots() {
  const candidates = [
    path.join(DSH_HOME, 'sessions'),
    path.join(APPDATA, '@deepseek-ai', 'dsh-desktop', 'sessions'),
    path.join(DSH_HOME, 'storages', 'sessions'),
  ]
  const found = []
  for (const candidate of candidates) {
    if (exists(candidate) && !found.includes(candidate)) found.push(candidate)
  }
  return found
}

/** The workspace index file, wherever this build keeps it. */
function indexFile() {
  const candidates = [
    path.join(DSH_HOME, 'storages', 'workspace.json'),
    path.join(DSH_HOME, 'workspace.json'),
    path.join(DSH_HOME, 'storages', 'workspaces.json'),
  ]
  for (const candidate of candidates) if (exists(candidate)) return candidate
  return candidates[0]
}

const WORKSPACE_JSON = indexFile()

/* ------------------------------------------------------------------ formats */

/** Which session file this directory holds, and how it is compressed. */
const SESSION_FILE_PATTERNS = [
  { re: /^session\.v(\d+)\.jsonl\.zstd$/iu, compression: 'zstd', jsonl: true },
  { re: /^session\.jsonl\.zstd$/iu, compression: 'zstd', jsonl: true },
  { re: /^session\.v(\d+)\.jsonl\.gz$/iu, compression: 'gz', jsonl: true },
  { re: /^session\.jsonl\.gz$/iu, compression: 'gz', jsonl: true },
  { re: /^session\.v(\d+)\.json$/iu, compression: 'none', jsonl: false },
  { re: /^session\.json$/iu, compression: 'none', jsonl: false },
  { re: /^session\.v(\d+)\.jsonl$/iu, compression: 'none', jsonl: true },
  { re: /^session\.jsonl$/iu, compression: 'none', jsonl: true },
]

function findSessionFile(dir) {
  let names = []
  try { names = fs.readdirSync(dir) } catch { return null }
  for (const pattern of SESSION_FILE_PATTERNS) {
    const hit = names.find((candidate) => pattern.re.test(candidate))
    if (hit !== undefined) {
      const version = Number(pattern.re.exec(hit)?.[1] ?? 0) || null
      return { file: path.join(dir, hit), name: hit, compression: pattern.compression, jsonl: pattern.jsonl, version }
    }
  }
  return null
}

const zstdReady = typeof zlib.zstdDecompressSync === 'function'
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/** Split a concatenated zstd stream into frames and inflate each one. */
function inflateZstdFrames(buf) {
  if (!zstdReady) return []
  const starts = []
  let at = 0
  while (true) {
    const hit = buf.indexOf(ZSTD_MAGIC, at)
    if (hit < 0) break
    starts.push(hit)
    at = hit + 4
  }
  if (starts.length === 0) {
    try { return [zlib.zstdDecompressSync(buf).toString('utf8')] } catch { return [] }
  }
  const out = []
  for (let i = 0; i < starts.length; i += 1) {
    const from = starts[i]
    const to = i + 1 < starts.length ? starts[i + 1] : buf.length
    try { out.push(zlib.zstdDecompressSync(buf.subarray(from, to)).toString('utf8')) } catch { /* skip frame */ }
  }
  return out
}

/** Decode a buffer to text whatever the file format asks for. */
function decode(buf, compression) {
  if (compression === 'zstd') return inflateZstdFrames(buf)
  if (compression === 'gz') {
    try { return [zlib.gunzipSync(buf).toString('utf8')] } catch { return [] }
  }
  return [buf.toString('utf8')]
}

/** Turn decoded chunks into events; a whole-file JSON document counts as one. */
function eventsOf(chunks) {
  const events = []
  for (const chunk of chunks) {
    const text = chunk.trim()
    if (text === '') continue
    if (text.startsWith('[') || text.startsWith('{')) {
      try {
        const parsed = JSON.parse(text)
        if (Array.isArray(parsed)) { events.push(...parsed); continue }
        if (typeof parsed === 'object' && parsed !== null && Array.isArray(parsed.events)) { events.push(...parsed.events); continue }
        if (typeof parsed === 'object' && parsed !== null && parsed.type !== undefined) { events.push(parsed); continue }
      } catch { /* fall through to line parsing */ }
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try { events.push(JSON.parse(line)) } catch { /* partial line at the frame edge */ }
    }
  }
  return events
}

/* ------------------------------------------------------------------ sessions */

const UUID_TAIL = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u

const within = (candidate, root) => {
  const relative = path.relative(root, candidate)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** Resolve one session directory, refusing anything outside a sessions root. */
function sessionDirOf(id) {
  if (typeof id !== 'string' || !UUID_TAIL.test(id) || id.includes('..')) return null
  for (const root of sessionRoots()) {
    let workspaceDirs = []
    try { workspaceDirs = fs.readdirSync(root, { withFileTypes: true }) } catch { continue }
    for (const workspace of workspaceDirs) {
      if (!workspace.isDirectory()) continue
      const candidate = path.join(root, workspace.name, id)
      try {
        if (fs.statSync(candidate).isDirectory() && within(candidate, root)) {
          return { dir: candidate, workspace: workspace.name, root }
        }
      } catch { /* not here */ }
    }
  }
  return null
}

/** Classify a session directory by its prefix. */
function kindOf(id) {
  if (id.startsWith('mnemon-task-')) return '任务'
  if (id.startsWith('mnemon-run-')) return '运行'
  if (id.startsWith('mnemon-review-owner-')) return '审查'
  if (id.startsWith('mnemon-review-')) return '审查'
  if (id.startsWith('session-taskboard-')) return '任务板'
  if (id.startsWith('session-')) return '对话'
  return '旧格式'
}

const flatten = (text) => String(text).replace(/\s+/gu, ' ').trim()

/** Text of the first user message inside a list of events. */
function titleFromEvents(events) {
  const out = { title: '', label: '', subagent: false, cwd: '', createdAt: null, version: null, origin: '', parentSession: '' }
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue
    if (event.type === 'session') {
      if (event.origin === 'subagent') out.subagent = true
      if (out.createdAt === null && event.createdAt !== undefined) out.createdAt = event.createdAt
      if (out.cwd === '' && typeof event.cwd === 'string') out.cwd = event.cwd
      if (out.origin === '' && typeof event.origin === 'string') out.origin = event.origin
      if (out.parentSession === '' && typeof event.parentSession === 'string') out.parentSession = event.parentSession
      if (out.version === null && typeof event.version === 'number') out.version = event.version
    }
    if (event.type === 'subagent/descriptor' && typeof event.data?.label === 'string' && out.label === '') {
      out.label = flatten(event.data.label).slice(0, 60)
    }
    if (out.title === '' && event.type === 'user/message' && event.data) {
      const content = Array.isArray(event.data.content) ? event.data.content : []
      const title = flatten(content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join(' '))
      if (title) out.title = title.slice(0, 100)
    }
  }
  return out
}

/** Read the head of a session: first user message, cwd and the subagent label. */
function inspect(found) {
  const result = { title: '', label: '', subagent: false, readable: true }
  if (found === null) return { ...result, readable: false }
  try {
    const fd = fs.openSync(found.file, 'r')
    const size = fs.fstatSync(fd).size
    const length = Math.min(size, HEAD_BYTES)
    const buf = Buffer.alloc(length)
    fs.readSync(fd, buf, 0, length, 0)
    fs.closeSync(fd)

    const events = eventsOf(decode(buf, found.compression))
    if (events.length === 0) result.readable = found.compression !== 'zstd' || zstdReady
    const info = titleFromEvents(events)
    result.title = info.title
    result.label = info.label
    result.subagent = info.subagent
  } catch { /* unreadable or truncated head */ }
  return result
}

/* ---------------------------------------------------------- workspace index */

/**
 * Normalise the three index shapes seen in the wild into one model:
 *   v2     { tables: { workspaces: { <uuid>: { title, sessionIds } } }, global: { archivedSessionIds } }
 *   array  { workspaces: [ { id, title, sessionIds } ] }  (or a bare array)
 *   flat   { <uuid>: { title, sessionIds } }
 */
function readIndex() {
  const empty = { shape: 'none', workspaces: [], archived: new Set(), pinned: new Set(), file: WORKSPACE_JSON, ok: false }
  let raw = ''
  try { raw = fs.readFileSync(WORKSPACE_JSON, 'utf8') } catch { return empty }
  let parsed = null
  try { parsed = JSON.parse(raw) } catch { return { ...empty, error: '索引不是合法 JSON' } }

  const model = { shape: 'none', workspaces: [], archived: new Set(), pinned: new Set(), file: WORKSPACE_JSON, ok: true }

  const takeList = (candidate) => {
    if (Array.isArray(candidate)) return candidate
    if (candidate !== null && typeof candidate === 'object') {
      return Object.entries(candidate).map(([key, value]) => ({ id: key, ...(value ?? {}) }))
    }
    return null
  }

  let list = null
  if (Array.isArray(parsed)) {
    model.shape = 'array'
    list = parsed
  } else if (parsed !== null && typeof parsed === 'object') {
    if (parsed.tables?.workspaces !== undefined) {
      model.shape = 'v2'
      list = takeList(parsed.tables.workspaces)
    } else if (parsed.workspaces !== undefined) {
      model.shape = 'array'
      list = takeList(parsed.workspaces)
    } else {
      const entries = Object.entries(parsed).filter(([, value]) => value !== null && typeof value === 'object' && Array.isArray(value.sessionIds))
      if (entries.length > 0) {
        model.shape = 'flat'
        list = entries.map(([key, value]) => ({ id: key, ...value }))
      }
    }

    const archives = parsed.global?.archivedSessionIds ?? parsed.archivedSessionIds ?? parsed.archived
    if (Array.isArray(archives)) for (const id of archives) model.archived.add(id)
    const pinnedIds = parsed.global?.pinnedSessionIds ?? parsed.pinnedSessionIds ?? parsed.pinned
    if (Array.isArray(pinnedIds)) for (const id of pinnedIds) model.pinned.add(id)
  }

  for (const record of list ?? []) {
    if (record === null || typeof record !== 'object') continue
    const key = String(record.id ?? record.key ?? record.uuid ?? '')
    const ids = Array.isArray(record.sessionIds) ? record.sessionIds : []
    const archived = Array.isArray(record.archivedSessionIds) ? record.archivedSessionIds : []
    for (const id of archived) model.archived.add(id)
    model.workspaces.push({
      key,
      title: typeof record.title === 'string' && record.title !== '' ? record.title : (typeof record.name === 'string' && record.name !== '' ? record.name : key),
      ids,
    })
  }
  return model
}

/** sessionId -> workspace title using whatever the index says. */
function indexMaps() {
  const model = readIndex()
  const map = new Map()
  for (const workspace of model.workspaces) {
    for (const id of workspace.ids) if (!map.has(id)) map.set(id, workspace.title)
  }
  return { model, map, archived: model.archived }
}

function readCache() {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) } catch { return {} }
}

function writeCache(cache) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true })
    const temp = `${CACHE_FILE}.tmp`
    fs.writeFileSync(temp, JSON.stringify(cache), 'utf8')
    fs.renameSync(temp, CACHE_FILE)
  } catch { /* best effort */ }
}

/** Walk every sessions root and describe every session found. */
function scan() {
  const { model, map, archived } = indexMaps()
  const cache = readCache()
  const nextCache = {}
  const sessions = []
  let bytes = 0
  let unreadable = 0
  const roots = sessionRoots()

  for (const root of roots) {
    let workspaceDirs = []
    try {
      workspaceDirs = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    } catch { continue }

    for (const workspace of workspaceDirs) {
      const workspacePath = path.join(root, workspace.name)
      let sessionDirs = []
      try {
        sessionDirs = fs.readdirSync(workspacePath, { withFileTypes: true }).filter((entry) => entry.isDirectory())
      } catch { continue }

      for (const session of sessionDirs) {
        const id = session.name
        const dir = path.join(workspacePath, id)
        const found = findSessionFile(dir)
        if (found === null) continue

        let size = 0
        let modified = 0
        try {
          const stat = fs.statSync(found.file)
          size = stat.size
          modified = stat.mtimeMs
        } catch { continue }

        const key = `${id}|${Math.round(modified)}|${size}|${found.name}`
        const cached = cache[key]
        let info = Array.isArray(cached) && cached.length === 2
          ? { title: cached[0], label: cached[1], subagent: false, readable: true }
          : typeof cached === 'string'
            ? { title: cached, label: '', subagent: false, readable: true }
            : null
        if (info === null) {
          info = inspect(found)
          if (!info.readable) unreadable += 1
        }
        nextCache[key] = [info.title, info.label]

        bytes += size
        sessions.push({
          id,
          workspace: workspace.name,
          workspaceTitle: map.get(id) ?? '',
          archived: archived.has(id),
          kind: info.subagent ? '子会话' : kindOf(id),
          size,
          modified,
          title: info.title,
          label: info.label,
          format: found.name,
        })
      }
    }
  }

  writeCache(nextCache)

  const newest = sessions.reduce((max, item) => (item.modified > max ? item.modified : max), 0)
  return {
    total: sessions.length,
    megabytes: Math.round(bytes / 1024 / 1024 * 10) / 10,
    workspaces: model.workspaces.length,
    workspacesOnDisk: roots.reduce((sum, root) => {
      try { return sum + fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).length } catch { return sum }
    }, 0),
    archivedCount: sessions.filter((item) => item.archived).length,
    newest,
    sessions,
    compat: {
      dshHome: DSH_HOME,
      roots: roots.length,
      indexShape: model.shape,
      indexOk: model.ok,
      indexFile: model.file,
      zstd: zstdReady,
      unreadable,
      formats: [...new Set(sessions.map((item) => item.format))],
    },
  }
}

/** Full description of one session: header, counts and first prompts. */
function detail(id) {
  const found = sessionDirOf(id)
  if (found === null) return { ok: false, error: '找不到该会话目录' }
  const file = findSessionFile(found.dir)
  if (file === null) return { ok: false, error: '该目录里没有可识别的会话文件' }

  const out = {
    ok: true,
    id,
    path: found.dir,
    workspace: found.workspace,
    format: file.name,
    createdAt: null,
    cwd: '',
    origin: '',
    parentSession: '',
    label: '',
    version: file.version,
    size: 0,
    modified: 0,
    counts: {},
    prompts: [],
    models: [],
    tools: [],
  }

  try {
    const stat = fs.statSync(file.file)
    out.size = stat.size
    out.modified = stat.mtimeMs
  } catch {
    return { ok: false, error: '会话文件不存在' }
  }

  try {
    const fd = fs.openSync(file.file, 'r')
    const length = Math.min(out.size, DETAIL_BYTES)
    const buf = Buffer.alloc(length)
    fs.readSync(fd, buf, 0, length, 0)
    fs.closeSync(fd)

    const counts = {}
    const prompts = []
    const models = new Set()
    const tools = new Set()

    for (const event of eventsOf(decode(buf, file.compression))) {
      if (event === null || typeof event !== 'object' || typeof event.type !== 'string') continue
      counts[event.type] = (counts[event.type] ?? 0) + 1
      if (event.type === 'session') {
        out.createdAt = event.createdAt ?? null
        out.cwd = event.cwd ?? ''
        out.origin = event.origin ?? ''
        out.parentSession = event.parentSession ?? ''
        if (typeof event.version === 'number') out.version = event.version
      }
      if (event.type === 'subagent/descriptor' && typeof event.data?.label === 'string') out.label = event.data.label
      if (event.type === 'user/message' && event.data && prompts.length < 3) {
        const content = Array.isArray(event.data.content) ? event.data.content : []
        const prompt = flatten(content.filter((part) => part?.type === 'text').map((part) => part?.text ?? '').join(' '))
        if (prompt) prompts.push(prompt.slice(0, 300))
      }
      if (typeof event.data?.model === 'string') models.add(event.data.model)
      if (event.type === 'tool/call' && typeof event.data?.toolName === 'string') tools.add(event.data.toolName)
    }

    out.counts = counts
    out.prompts = prompts
    out.models = [...models].slice(0, 6)
    out.tools = [...tools].slice(0, 12)
    if (Object.keys(counts).length === 0 && file.compression === 'zstd' && !zstdReady) {
      out.error = '当前运行时没有 zstd 解码能力，无法读取事件'
    }
  } catch (error) {
    out.error = String(error?.message ?? error)
  }

  return out
}

/** Write the list as a CSV the user can hand to anyone, and say where it went. */
function exportCsv(sessions) {
  const stampText = new Date().toISOString().replace(/[:T]/gu, '-').slice(0, 16)
  const target = path.join(EXPORT_DIR, `dsh-session-list-${stampText}.csv`)
  const quote = (value) => `"${String(value ?? '').replace(/"/gu, '""')}"`
  const lines = [['会话ID', '标题', '工作区', '类型', '已归档', '大小KB', '最近活跃', '文件'].map(quote).join(',')]
  for (const item of sessions) {
    lines.push([
      item.id,
      item.title || item.label,
      item.workspaceTitle || item.workspace,
      item.kind,
      item.archived ? '是' : '否',
      Math.round(item.size / 1024),
      new Date(item.modified).toLocaleString('zh-CN', { hour12: false }),
      item.format ?? '',
    ].map(quote).join(','))
  }
  try {
    fs.mkdirSync(EXPORT_DIR, { recursive: true })
    fs.writeFileSync(target, `\uFEFF${lines.join('\r\n')}`, 'utf8')
    return { ok: true, path: target, rows: sessions.length }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
}

/** Open Explorer with the session folder selected. */
function reveal(id) {
  const found = sessionDirOf(id)
  if (found === null) return { ok: false, error: '找不到该会话目录' }
  try {
    execFile('explorer.exe', [found.dir], { windowsHide: true }, () => {})
    return { ok: true, path: found.dir }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
}

/* --------------------------------------------------------------------- index */

const stamp = () => new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 19)

/**
 * Rewrite the workspace index, preserving whichever shape it was found in.
 *
 * The edit is applied to the parsed document, written to a temp file, parsed
 * back and only then swapped in. Any failure restores the previous bytes.
 */
function mutateIndex(edit) {
  let original
  try {
    original = fs.readFileSync(WORKSPACE_JSON, 'utf8')
  } catch (error) {
    return { ok: false, error: `索引文件不可读：${String(error?.message ?? error)}` }
  }

  let parsed
  try {
    parsed = JSON.parse(original)
  } catch (error) {
    return { ok: false, error: `索引文件不是合法 JSON：${String(error?.message ?? error)}` }
  }

  const backup = `${WORKSPACE_JSON}.bak-stamp-${stamp()}`
  try {
    fs.writeFileSync(backup, original, 'utf8')
  } catch (error) {
    return { ok: false, error: `索引备份失败：${String(error?.message ?? error)}` }
  }

  const patched = edit(parsed)
  const next = patched ?? parsed
  const text = `${JSON.stringify(next, null, 2)}\n`
  const temp = `${WORKSPACE_JSON}.tmp`
  try {
    fs.writeFileSync(temp, text, 'utf8')
    JSON.parse(fs.readFileSync(temp, 'utf8'))
    fs.renameSync(temp, WORKSPACE_JSON)
  } catch (error) {
    try { fs.rmSync(temp, { force: true }) } catch { /* nothing to clean */ }
    try { fs.writeFileSync(WORKSPACE_JSON, original, 'utf8') } catch { /* already intact */ }
    return { ok: false, error: `索引写入失败，已回滚：${String(error?.message ?? error)}` }
  }

  return { ok: true, backup }
}

/** Apply one id-filter to every array in the document that names sessions. */
function filterIndex(parsed, shouldDrop) {
  const walk = (node, depth) => {
    if (node === null || typeof node !== 'object' || depth > 6) return
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i -= 1) {
        const value = node[i]
        if (typeof value === 'string' && shouldDrop(value)) node.splice(i, 1)
        else walk(value, depth + 1)
      }
      return
    }
    for (const key of Object.keys(node)) {
      const value = node[key]
      if (Array.isArray(value) && (key === 'sessionIds' || key === 'archivedSessionIds' || key === 'pinnedSessionIds' || key === 'archived' || key === 'pinned')) {
        node[key] = value.filter((id) => !(typeof id === 'string' && shouldDrop(id)))
      } else {
        walk(value, depth + 1)
      }
    }
  }
  walk(parsed, 0)
  return parsed
}

/** Where a session id was referenced, before we remove it. */
function indexRefsOf(id) {
  const model = readIndex()
  const workspaceKeys = []
  for (const workspace of model.workspaces) if (workspace.ids.includes(id)) workspaceKeys.push(workspace.key)
  return { workspaceKeys, archived: model.archived.has(id), pinned: model.pinned.has(id) }
}

/** Drop every dangling reference to these ids from the workspace index. */
function dropIndexRefs(ids) {
  const drop = new Set(ids)
  return mutateIndex((parsed) => filterIndex(parsed, (id) => drop.has(id)))
}

/** Put references back for sessions that came out of the trash. */
function addIndexRefs(entries) {
  const model = readIndex()
  return mutateIndex((parsed) => {
    const push = (list, id) => {
      if (!Array.isArray(list)) return
      if (!list.includes(id)) list.push(id)
    }

    const tables = parsed?.tables?.workspaces
    if (model.shape === 'v2' && tables !== null && typeof tables === 'object') {
      for (const entry of entries) {
        for (const key of entry.workspaceKeys ?? []) {
          const record = tables[key]
          if (record === undefined) continue
          if (!Array.isArray(record.sessionIds)) record.sessionIds = []
          push(record.sessionIds, entry.id)
        }
        if (entry.archived) {
          if (!Array.isArray(parsed.global?.archivedSessionIds)) {
            if (parsed.global === undefined) parsed.global = {}
            if (!Array.isArray(parsed.global.archivedSessionIds)) parsed.global.archivedSessionIds = []
          }
          push(parsed.global.archivedSessionIds, entry.id)
        }
        if (entry.pinned) {
          if (parsed.global === undefined) parsed.global = {}
          if (!Array.isArray(parsed.global.pinnedSessionIds)) parsed.global.pinnedSessionIds = []
          push(parsed.global.pinnedSessionIds, entry.id)
        }
      }
      return parsed
    }

    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.workspaces) ? parsed.workspaces : null)
    if (list !== null) {
      for (const entry of entries) {
        for (const key of entry.workspaceKeys ?? []) {
          const record = list.find((candidate) => candidate !== null && typeof candidate === 'object'
            && String(candidate.id ?? candidate.key ?? candidate.uuid ?? '') === key)
          if (record === undefined) continue
          if (!Array.isArray(record.sessionIds)) record.sessionIds = []
          push(record.sessionIds, entry.id)
        }
      }
      return parsed
    }

    for (const entry of entries) {
      for (const key of entry.workspaceKeys ?? []) {
        const record = parsed?.[key]
        if (record === null || typeof record !== 'object') continue
        if (!Array.isArray(record.sessionIds)) record.sessionIds = []
        push(record.sessionIds, entry.id)
      }
    }
    return parsed
  })
}

/* --------------------------------------------------------------------- trash */

/** Move one session folder into this batch's trash folder. */
function moveToTrash(id, batchDir) {
  const found = sessionDirOf(id)
  if (found === null) return { ok: false, error: '找不到该会话目录（可能已被删除）' }
  if (!within(found.dir, found.root)) return { ok: false, error: '路径校验未通过，已拒绝' }

  const target = path.join(batchDir, id)
  try {
    fs.mkdirSync(batchDir, { recursive: true })
    try {
      fs.renameSync(found.dir, target)
    } catch (error) {
      if (error?.code !== 'EXDEV') throw error
      fs.cpSync(found.dir, target, { recursive: true })
      fs.rmSync(found.dir, { recursive: true, force: true })
    }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }

  let size = 0
  let title = ''
  const moved = findSessionFile(target)
  if (moved !== null) {
    try { size = fs.statSync(moved.file).size } catch { /* unreadable */ }
    title = inspect(moved).title
  }

  return {
    ok: true,
    entry: {
      id,
      from: found.dir,
      to: target,
      root: found.root,
      workspace: found.workspace,
      size,
      title,
      at: Date.now(),
      ...indexRefsOf(id),
    },
  }
}

/** Move a batch of sessions to the trash, then clean the index once. */
function trashMany(ids) {
  const unique = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string'))]
  if (unique.length === 0) return { ok: false, error: '没有选择任何会话' }

  const batchDir = path.join(TRASH_ROOT, stamp())
  const moved = []
  const failed = []
  for (const id of unique) {
    const result = moveToTrash(id, batchDir)
    if (result.ok) moved.push(result.entry)
    else failed.push({ id, error: result.error })
  }

  if (moved.length === 0) return { ok: false, error: failed[0]?.error ?? '没有会话被移动', failed }

  try {
    fs.writeFileSync(path.join(batchDir, 'manifest.json'), JSON.stringify({ at: Date.now(), entries: moved }, null, 2), 'utf8')
  } catch { /* the folders are already safe; a manifest is a convenience */ }

  const index = dropIndexRefs(moved.map((entry) => entry.id))
  return {
    ok: true,
    moved: moved.length,
    bytes: moved.reduce((sum, entry) => sum + entry.size, 0),
    entries: moved.map((entry) => ({ id: entry.id, title: entry.title, to: entry.to })),
    failed,
    index,
    batch: batchDir,
  }
}

/** Every trashed session, newest batch first. */
function trashList() {
  const batches = []
  let entries = []
  try {
    for (const batch of fs.readdirSync(TRASH_ROOT, { withFileTypes: true })) {
      if (!batch.isDirectory()) continue
      const batchDir = path.join(TRASH_ROOT, batch.name)
      let manifest = null
      try { manifest = JSON.parse(fs.readFileSync(path.join(batchDir, 'manifest.json'), 'utf8')) } catch { /* older batch */ }
      const known = new Map((manifest?.entries ?? []).map((entry) => [entry.id, entry]))
      for (const item of fs.readdirSync(batchDir, { withFileTypes: true })) {
        if (!item.isDirectory()) continue
        const dir = path.join(batchDir, item.name)
        let size = 0
        const found = findSessionFile(dir)
        if (found !== null) { try { size = fs.statSync(found.file).size } catch { /* unreadable */ } }
        const meta = known.get(item.name)
        entries.push({
          id: item.name,
          batch: batch.name,
          dir,
          size,
          title: meta?.title ?? '',
          workspace: meta?.workspace ?? '',
          from: meta?.from ?? '',
          at: meta?.at ?? 0,
          workspaceKeys: Array.isArray(meta?.workspaceKeys) ? meta.workspaceKeys : [],
          archived: meta?.archived === true,
          pinned: meta?.pinned === true,
        })
      }
      batches.push(batch.name)
    }
  } catch { /* no trash yet */ }
  entries.sort((left, right) => right.at - left.at || right.batch.localeCompare(left.batch))
  return { ok: true, total: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.size, 0), batches: batches.length, entries }
}

/** Move sessions back where they came from and restore their index entries. */
function restoreMany(ids) {
  const wanted = new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string'))
  if (wanted.size === 0) return { ok: false, error: '没有选择任何会话' }

  const roots = sessionRoots()
  const fallbackRoot = roots[0] ?? path.join(DSH_HOME, 'sessions')
  const restored = []
  const failed = []

  for (const entry of trashList().entries) {
    if (!wanted.has(entry.id)) continue
    const root = entry.from !== '' ? path.win32.dirname(path.win32.dirname(entry.from)) : fallbackRoot
    const back = entry.from !== '' ? entry.from : path.join(fallbackRoot, entry.workspace, entry.id)
    if (!within(back, root)) { failed.push({ id: entry.id, error: '原路径校验未通过' }); continue }
    if (!within(entry.dir, TRASH_ROOT)) { failed.push({ id: entry.id, error: '回收站路径校验未通过' }); continue }
    if (exists(back)) { failed.push({ id: entry.id, error: '原位置已存在同名目录，未覆盖' }); continue }
    try {
      fs.mkdirSync(path.dirname(back), { recursive: true })
      fs.renameSync(entry.dir, back)
      // the index no longer mentions this id, so the refs recorded at delete
      // time are what gets written back
      restored.push({
        id: entry.id,
        path: back,
        workspaceKeys: entry.workspaceKeys ?? [],
        archived: entry.archived === true,
        pinned: entry.pinned === true,
      })
    } catch (error) {
      failed.push({ id: entry.id, error: String(error?.message ?? error) })
    }
  }

  if (restored.length === 0) return { ok: false, error: failed[0]?.error ?? '没有可恢复的会话', failed }

  const index = addIndexRefs(restored.filter((item) => (item.workspaceKeys ?? []).length > 0 || item.archived || item.pinned))
  return { ok: true, restored: restored.length, entries: restored, failed, index }
}

/** Delete trash folders for good. Needs the confirm token, no exceptions. */
function purgeMany(ids, token) {
  if (token !== PURGE_TOKEN) return { ok: false, error: '缺少确认口令，已拒绝永久删除' }
  const wanted = new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string'))
  if (wanted.size === 0) return { ok: false, error: '没有选择任何会话' }

  const removed = []
  const failed = []
  for (const entry of trashList().entries) {
    if (!wanted.has(entry.id)) continue
    if (!within(entry.dir, TRASH_ROOT)) { failed.push({ id: entry.id, error: '路径校验未通过' }); continue }
    try {
      fs.rmSync(entry.dir, { recursive: true, force: false })
      removed.push(entry.id)
    } catch (error) {
      failed.push({ id: entry.id, error: String(error?.message ?? error) })
    }
  }
  return { ok: true, purged: removed.length, removed, failed }
}

/* -------------------------------------------------------------------- routes */

async function handleAction(request) {
  let payload = {}
  try {
    const text = await request.text()
    if (text.length > MAX_REQUEST_BYTES) return json(413, { ok: false, error: '请求过大' })
    payload = text === '' ? {} : JSON.parse(text)
  } catch {
    return json(400, { ok: false, error: '请求体不是合法 JSON' })
  }

  switch (payload.action) {
    case 'detail':
      return json(200, detail(payload.id))
    case 'reveal':
      return json(200, reveal(payload.id))
    case 'export': {
      const list = scan().sessions
      return json(200, exportCsv(list))
    }
    case 'trash':
      return json(200, trashMany(payload.ids))
    case 'trashList':
      return json(200, trashList())
    case 'restore':
      return json(200, restoreMany(payload.ids))
    case 'purge':
      return json(200, purgeMany(payload.ids, payload.confirm))
    default:
      return json(400, { ok: false, error: `未知操作：${payload.action}` })
  }
}

/**
 * Register a fetch route against whichever option names this build accepts.
 *
 * Newer builds require `requestBody` for any non-GET route; older ones reject
 * the unknown key. Each variant is tried in turn and the first that does not
 * throw wins.
 */
function registerRoute(ctx, spec) {
  const attempts = [
    spec,
    { ...spec, body: spec.requestBody },
    { ...spec, requestBody: undefined },
    { ...spec, methods: undefined, method: spec.methods?.[0] ?? 'GET' },
  ]
  let lastError = null
  for (const attempt of attempts) {
    const options = Object.fromEntries(Object.entries(attempt).filter(([, value]) => value !== undefined))
    try {
      const dispose = ctx.effect(() => ctx.connection.fetch.register(options), `session-cleaner: ${spec.path}`)
      return { ok: true, dispose }
    } catch (error) {
      lastError = error
    }
  }
  return { ok: false, error: String(lastError?.message ?? lastError) }
}

export function apply(ctx) {
  registerRoute(ctx, {
    path: SCAN_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      try {
        return json(200, { ok: true, ...scan() })
      } catch (error) {
        return json(500, { ok: false, error: String(error?.message ?? error) })
      }
    },
  })

  registerRoute(ctx, {
    path: ACTION_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: (request) => handleAction(request),
  })

  ctx.on('webserver/index-inject', (table) => {
    table.push({
      kind: 'global',
      name: '__DSH_SESSION_CLEANER__',
      value: { routePath: SCAN_PATH, actionPath: ACTION_PATH },
    })
  })
}