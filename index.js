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
 *   • session kind   header `origin` (subagent / side / rewind) → id prefix
 *   • workspace index tables.workspaces (v2), a bare array, or a flat map
 *   • fetch routes   requestBody / body / no option at all
 *   • host layout    project folders named --<cwd>-- or _no-cwd, sessions/<any>/<id>/
 *
 * Everything is read-only except the delete path, which stages sessions in
 * ~/.dsh/session-trash and needs the DELETE token to remove them for good.
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFile } from 'node:child_process'

export const name = 'mrbisnb-session-cleaner'

/** The connection service owns the /api fence and the fetch bridge. */
export const inject = ['connection']

const SCAN_PATH = '/api/mrbisnb-session-cleaner/scan'
const ACTION_PATH = '/api/mrbisnb-session-cleaner/action'

/**
 * Which build is actually loaded. The mount probe used to write a hard-coded
 * string, which made "装机的是哪一版" unanswerable from the diagnostic file.
 */
const PLUGIN_VERSION = (() => {
  try {
    const raw = fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')
    const version = JSON.parse(raw).version
    return typeof version === 'string' && version !== '' ? version : 'unknown'
  } catch { return 'unknown' }
})()

const HOME = process.env.USERPROFILE ?? process.env.HOME ?? ''
const APPDATA = process.env.APPDATA ?? path.join(HOME, 'AppData', 'Roaming')
const DSH_HOME = process.env.DSH_HOME && process.env.DSH_HOME !== ''
  ? process.env.DSH_HOME
  : path.join(HOME, '.dsh')
const TRASH_ROOT = path.join(DSH_HOME, 'session-trash')
const CACHE_DIR = path.join(DSH_HOME, 'storages', 'mrbisnb-session-cleaner')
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

/**
 * Classify one session.
 *
 * The header's `origin` wins over the directory prefix, because a derived
 * session keeps the id shape of what it was derived from. DSH 0.3.0 added
 * `side` (sidebar conversation, `/side`) and `rewind` (rolled back branch) to
 * the `subagent` value that 0.2.x already wrote; anything else stays a plain
 * chat and falls back to the prefix rules.
 */
function sessionKind(id, info) {
  // `subagent` arrives both as the legacy header flag and as an origin value,
  // and the title cache only keeps the origin, so both routes are honoured.
  if (info.subagent || info.origin === 'subagent') return '子会话'
  if (info.origin === 'side') return '侧栏对话'
  if (info.origin === 'rewind') return '回退'
  // 0.3.0-rc.2 起多了 `fork`：从某条会话分叉出来的分支，磁盘上同样是普通会话文件。
  if (info.origin === 'fork') return '分叉'
  return kindOf(id)
}

const flatten = (text) => String(text).replace(/\s+/gu, ' ').trim()

/** How much of a conversation the preview block shows, and how wide each line is. */
const PREVIEW_RECORDS = 24
const PREVIEW_CHARS = 400
/** Leading `<tag>…</tag>` blocks the host injects ahead of the real user text. */
const INJECTED_BLOCK = /^\s*<[A-Za-z][^>]*>[\s\S]*?<\/[A-Za-z][^>]*>\s*/u
/** Whatever is left of such a block once its inner tags were matched first. */
const STRAY_TAG = /^\s*<\/?[A-Za-z][^>]*>\s*/u
/**
 * Injected preambles that arrive as ordinary text rather than inside a tag.
 * They carry no meaning about the conversation, so they are skipped — the
 * pattern list is deliberately short and anchored, so real user text survives.
 */
const PREVIEW_NOISE = [
  /^Time sampled while preparing/u,
  /^\[MNEMON\]/u,
  /^MNEMON RUNTIME MEMORY SNAPSHOT/u,
  /^If the user names a skill, or the task clearly matches/u,
  /^Use only names in this replacement catalog/u,
  /^background job [\w-]+/u,
  /^You are repeating the exact same tool call/u,
  /^\[DVR /u,
  /^Vision Router trusted execution metadata/u,
  /^（以上是历史记忆数据/u,
]

/**
 * 代码不进预览：源码、命令、脚本对"这通会话在干什么"没有帮助，还占掉 400 字的额度。
 * 唯一的例外是报错——报错是结果，不是源码，留着才知道哪步卡住了。
 */
const CODE_OMITTED = '（代码已省略）'
/** 闭合的代码块；未闭合的那种被裁断时也按同一条路走。 */
const CODE_FENCE = /```[^\n]*\n([\s\S]*?)(?:```|$)/gu
/** 行内代码只脱掉反引号，里面的词（文件名、参数名）本身是可读的。 */
const INLINE_CODE = /`([^`\n]+)`/gu
/**
 * 报错行的形状：行首就是错误类型（可带 `[`、`-`、时间戳之类的前缀），
 * 而不是"这句话里恰好出现了 error 这个词"——搜索结果标题、任务列表里
 * 的 "报错" / "failed" 都不是报错，不该被抬进预览。
 */
const ERROR_LINE = /^[^\p{L}\p{N}]{0,8}(?:error|errors|exception|traceback|fatal|panic|failed|failure|npm\s+err|econn[a-z]+|err_[a-z_]+|eperm|enoent|eacces|eaddrinuse|exit\s+code|exit\s+status|not\s+found|no\s+such\s+file|command\s+not\s+found|报错|错误|异常|失败|超时|权限不足|找不到)(?=[\s:：\-—]|$)/iu
/** 一次预览最多留几条报错，剩下的收成一行汇总。 */
const PREVIEW_ERRORS = 3

/** 挑出文本里的报错行，最多 max 行，每行截到 160 字。 */
function errorLines(text, max = 2) {
  const lines = String(text).split(/\r?\n/u).map((line) => line.trim()).filter((line) => line !== '')
  const hits = lines.filter((line) => line.length <= 300 && ERROR_LINE.test(line))
  return hits.slice(0, max).map((line) => line.slice(0, 160))
}

/** 去掉代码，留下报错。 */
function stripCode(text) {
  let out = String(text)
  out = out.replace(CODE_FENCE, (_match, body) => {
    const errors = errorLines(body)
    return errors.length === 0 ? ` ${CODE_OMITTED} ` : ` ${CODE_OMITTED}；报错：${errors.join(' / ')} `
  })
  out = out.replace(INLINE_CODE, '$1')
  out = out.replace(/```+/gu, ' ')
  return out
}

/**
 * 工具结果里能读到的文本。真实的 `tool/result` 把内容放在 `data.message.content[]`，
 * 老格式可能直接挂在 `data` 上——两种都认，且只取文本，不去序列化对象
 * （序列化会把整段 JSON 拖进预览，正是要避免的"代码"）。
 */
function resultText(data) {
  if (data === null || typeof data !== 'object') return ''
  const message = data.message !== null && typeof data.message === 'object' ? data.message : data
  const parts = Array.isArray(message.content) ? message.content : []
  const joined = parts
    .filter((part) => (part?.type === undefined || part?.type === 'text') && typeof part?.text === 'string')
    .map((part) => part.text)
    .join('\n')
  if (joined.trim() !== '') return joined
  for (const key of ['text', 'error', 'output', 'stderr', 'stdout', 'result']) {
    if (typeof message[key] === 'string' && message[key].trim() !== '') return message[key]
  }
  return ''
}

/**
 * Condense events into a short transcript.
 *
 * Only what a reader needs to recognise a session: who spoke, what was said
 * (flattened and clipped), and which tools ran. Reasoning blocks, state
 * snapshots, token counters and every other event type are dropped, so the
 * result reads like a summary rather than a dump.
 *
 * User messages often begin with injected scaffolding — `<system-reminder>`
 * dumps, skill preambles, mnemonic snapshots — which would otherwise be the
 * first thing the preview shows. Those leading blocks are stripped; a message
 * that is nothing but scaffolding is skipped entirely.
 *
 * Tool calls stay out entirely: a session can make hundreds of them, and listing
 * even a few would push the conversation out. Only an error is rescued — from a
 * code block or from a tool result — because that is what explains a session
 * that stalled.
 *
 * Code stays out: fenced blocks in a message become a short placeholder, and the
 * only thing kept from one is an error line — that is the outcome, not source.
 */
function transcriptOf(events, limit = PREVIEW_RECORDS) {
  const all = []
  let cut = false
  /** callId → 工具名：结果事件本身不带名字，只能跟调用对上。 */
  const callNames = new Map()
  let errorsShown = 0
  let errorsHidden = 0

  // The budget counts raw records, not lines: tool traffic is dense, and cutting
  // on lines alone would stop before the assistant ever gets to speak.
  const budget = limit * 30
  for (const event of events) {
    if (all.length >= budget) { cut = true; break }
    if (event === null || typeof event !== 'object') continue
    if (event.type === 'user/message' || event.type === 'assistant/message') {
      const content = Array.isArray(event.data?.content) ? event.data.content : []
      let raw = content
        .filter((part) => part?.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('\n')
      for (let i = 0; i < 12 && (INJECTED_BLOCK.test(raw) || STRAY_TAG.test(raw)); i += 1) {
        raw = raw.replace(INJECTED_BLOCK, '').replace(STRAY_TAG, '')
      }
      const text = flatten(stripCode(raw))
      if (text === '') continue
      if (event.type === 'user/message' && PREVIEW_NOISE.some((pattern) => pattern.test(text))) continue
      all.push({ role: event.type === 'user/message' ? 'user' : 'assistant', text: text.slice(0, PREVIEW_CHARS) })
      continue
    }
    // 工具调用本身不占行：预览要看的是"说了什么"和"哪一步出了错"，
    // 一次会话来几十上百次调用，列出来只会把对话挤出去。只记住名字给报错用。
    if (event.type === 'tool/call') {
      const name = event.data?.toolName ?? event.data?.name ?? 'tool'
      const callId = event.data?.callId ?? event.data?.id
      if (callId !== undefined) callNames.set(String(callId), String(name))
      continue
    }
    // 工具结果是报错最常出现的地方：只把报错那一行带进预览，
    // 其余（编译输出、源码、日志尾巴）统统丢掉。
    if (typeof event.type === 'string' && event.type.startsWith('tool/')) {
      const text = resultText(event.data)
      if (text === '') continue
      const message = event.data?.message ?? event.data
      const flagged = message?.isError === true
      const errors = errorLines(text)
      if (!flagged && errors.length === 0) continue
      if (errorsShown >= PREVIEW_ERRORS) { errorsHidden += 1; continue }
      const callId = message?.toolCallId ?? event.data?.callId
      const name = (callId !== undefined && callNames.get(String(callId))) || event.data?.toolName || event.data?.name || 'tool'
      const detail = errors.length > 0 ? errors.join(' / ') : flatten(text).slice(0, 160)
      const line = `${name} 报错：${detail}`
      // 同一条报错连着来好几次（重试同一个失败调用）只留第一行，其余算进汇总。
      const previous = all.length > 0 ? all[all.length - 1].text : ''
      if (previous === line) { errorsHidden += 1; continue }
      all.push({ role: 'tool', text: line })
      errorsShown += 1
    }
  }
  if (errorsHidden > 0) all.push({ role: 'tool', text: `…另有 ${errorsHidden} 次报错` })
  return { entries: all.slice(0, limit), more: cut || all.length > limit }
}

/**
 * Title of a session.
 *
 * The client writes an explicit `session/title` event (and rewrites it when the
 * user renames a session); sessions that never got a user message — bot tasks,
 * subagent runs, mnemon jobs — only have that event, which is why it wins over
 * the first user message. The event is also the only source that survives a
 * rename, so the last one in the file is the current title.
 */
function titleFromEvents(events) {
  const out = { title: '', label: '', subagent: false, cwd: '', createdAt: null, version: null, origin: '', parentSession: '', declaredTitle: '', empty: true }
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
    if (event.type === 'session/title') {
      const declared = typeof event.data?.title === 'string' ? flatten(event.data.title) : ''
      if (declared !== '') out.declaredTitle = declared.slice(0, 100)
    }
    if (event.type === 'user/message' || event.type === 'assistant/message') out.empty = false
    if (out.title === '' && event.type === 'user/message' && event.data) {
      const content = Array.isArray(event.data.content) ? event.data.content : []
      const title = flatten(content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join(' '))
      if (title) out.title = title.slice(0, 100)
    }
  }
  if (out.declaredTitle !== '') out.title = out.declaredTitle
  return out
}

/** Read the head of a session: first user message, cwd and the subagent label. */
function inspect(found) {
  const result = { title: '', label: '', subagent: false, origin: '', readable: true, empty: false }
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
    result.origin = info.origin
    result.empty = info.empty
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

/**
 * Save the title cache, but only when it actually changed: the panel rescans on
 * every open and an unconditional write turns a read-only page into a disk write.
 */
function writeCache(cache, previous) {
  try {
    const next = JSON.stringify(cache)
    if (previous !== undefined && JSON.stringify(previous) === next) return
    fs.mkdirSync(CACHE_DIR, { recursive: true })
    const temp = `${CACHE_FILE}.tmp`
    fs.writeFileSync(temp, next, 'utf8')
    fs.renameSync(temp, CACHE_FILE)
  } catch { /* best effort */ }
}

/**
 * Readable name for a workspace directory the index never named.
 * The client's mangled form (two dashes wrapped around a path with dashes in
 * place of separators, e.g. its bot workspace) is decoded back into a path.
 * Kept short: the column is 150px wide and the panel shows the tail.
 */
function prettyWorkspaceName(name) {
  const raw = String(name)
  // only the client's path-mangled form gets decoded; a plain folder name is
  // already readable and rewriting its dashes would be a lie
  if (!/^--.*--$/u.test(raw)) return raw
  const asPath = raw.slice(2, -2).replace(/-/gu, '\\').replace(/^([A-Za-z])\\/u, '$1:\\')
  return asPath.length > 42 ? `…${asPath.slice(-41)}` : asPath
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

        // cache schema version: bump when the extraction rules change, so old
        // entries (e.g. titles taken before session/title was read) are ignored.
        // v3 also stores the header origin, added when DSH 0.3.0 introduced the
        // `side` and `rewind` session kinds.
        const key = `v3|${id}|${Math.round(modified)}|${size}|${found.name}`
        const cached = cache[key]
        let info = Array.isArray(cached) && cached.length >= 2
          ? { title: cached[0], label: cached[1], subagent: false, origin: cached[3] ?? '', readable: true, empty: cached[2] === 1 }
          : typeof cached === 'string'
            ? { title: cached, label: '', subagent: false, origin: '', readable: true, empty: false }
            : null
        if (info === null) {
          info = inspect(found)
          if (!info.readable) unreadable += 1
        }
        nextCache[key] = [info.title, info.label, info.empty ? 1 : 0, info.origin ?? '']

        bytes += size
        sessions.push({
          id,
          workspace: workspace.name,
          // the index only knows the four workspaces the client opened; sessions
          // from bot/mnemon runs live in mangled directory names, so fall back to
          // a readable form of the directory instead of an empty label
          workspaceTitle: map.get(id) ?? prettyWorkspaceName(workspace.name),
          archived: archived.has(id),
          kind: sessionKind(id, info),
          size,
          modified,
          title: info.title,
          label: info.label,
          empty: info.empty === true,
          format: found.name,
        })
      }
    }
  }

  writeCache(nextCache, cache)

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
    preview: { entries: [], truncated: false, limit: PREVIEW_RECORDS },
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
    const events = eventsOf(decode(buf, file.compression))

    for (const event of events) {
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

    // one extra record is read purely to tell "exactly this many" from "cut off"
    const head = transcriptOf(events, PREVIEW_RECORDS)
    out.preview = {
      entries: head.entries,
      truncated: head.more || out.size > length,
      limit: PREVIEW_RECORDS,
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
  const stampText = new Date().toISOString().replace(/[:T]/gu, '-').slice(0, 19)
  const target = path.join(EXPORT_DIR, `dsh-session-list-${stampText}.csv`)
  // 会话标题是从磁盘上的会话文件里读出来的，属于外部输入。Excel/LibreOffice
  // 会把以 = + - @ 开头的单元格当公式执行（CSV 注入），所以先加单引号中和。
  const FORMULA_LEAD = /^[=+\-@\t\r]/u
  const quote = (value) => {
    let text = String(value ?? '')
    if (FORMULA_LEAD.test(text)) text = `'${text}`
    return `"${text.replace(/"/gu, '""')}"`
  }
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

  pruneIndexBackups()
  return { ok: true, backup }
}

/**
 * Keep only the ten newest automatic index backups.
 * Every delete/restore writes one; without pruning the storage folder turns into
 * a pile of near-identical files after a few dozen operations.
 */
function pruneIndexBackups(keep = 10) {
  const dir = path.dirname(WORKSPACE_JSON)
  const prefix = `${path.basename(WORKSPACE_JSON)}.bak-stamp-`
  let names = []
  try { names = fs.readdirSync(dir).filter((name) => name.startsWith(prefix)).sort() } catch { return 0 }
  let removed = 0
  for (const name of names.slice(0, Math.max(0, names.length - keep))) {
    try { fs.rmSync(path.join(dir, name), { force: true }); removed += 1 } catch { /* leave it */ }
  }
  return removed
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

    /**
     * Put the archived / pinned markers back for non-v2 layouts.
     * They live either in `global` or next to the workspace list; when a layout
     * has no such container at all the flag is dropped rather than inventing a
     * key that the client would not read.
     */
    const restoreFlags = (container, entry) => {
      if (container === null || typeof container !== 'object' || Array.isArray(container)) return
      const host = container.global !== null && typeof container.global === 'object' ? container.global : container
      const existing = (names) => names.find((name) => Array.isArray(host[name]))
      const write = (names, id) => {
        const name = existing(names)
        if (name !== undefined) { push(host[name], id); return }
        // a flat map has nowhere to keep the marker; a `global` object does
        if (host === container) return
        host[names[0]] = [id]
      }
      if (entry.archived) write(['archivedSessionIds', 'archived'], entry.id)
      if (entry.pinned) write(['pinnedSessionIds', 'pinned'], entry.id)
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
        // array/flat layouts keep the archive and pin lists next to the array;
        // losing them here would silently un-archive a restored session
        restoreFlags(Array.isArray(parsed) ? null : parsed, entry)
      }
      return parsed
    }

    for (const entry of entries) {
      const containers = []
      for (const key of entry.workspaceKeys ?? []) {
        const record = parsed?.[key]
        if (record !== null && typeof record === 'object' && !Array.isArray(record)) {
          if (!Array.isArray(record.sessionIds)) record.sessionIds = []
          push(record.sessionIds, entry.id)
          containers.push(record)
        }
      }
      // a flat layout keeps the archive list inside each workspace record
      containers.push(parsed)
      for (const container of containers) restoreFlags(container, entry)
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

/**
 * Move sessions back where they came from and restore their index entries.
 *
 * Refuses instead of guessing: a session put back into a workspace folder the
 * client no longer mounts — or into the sessions root without a workspace layer
 * — disappears from the UI even though the bytes are on disk, which looks
 * exactly like data loss.
 */
function restoreMany(ids) {
  const wanted = new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string'))
  if (wanted.size === 0) return { ok: false, error: '没有选择任何会话' }

  const roots = sessionRoots()
  const restored = []
  const failed = []

  for (const entry of trashList().entries) {
    if (!wanted.has(entry.id)) continue
    if (!within(entry.dir, TRASH_ROOT)) { failed.push({ id: entry.id, error: '回收站路径校验未通过' }); continue }
    if (entry.from === '') {
      failed.push({ id: entry.id, error: `这个批次没有 manifest，无法确定原工作区；目录还在 ${entry.dir}` })
      continue
    }

    const root = path.win32.dirname(path.win32.dirname(entry.from))
    if (!roots.some((known) => path.resolve(known).toLowerCase() === path.resolve(root).toLowerCase())) {
      failed.push({ id: entry.id, error: `原工作区根 ${root} 已不再是本机的会话目录，未放回` })
      continue
    }
    if (!within(entry.from, root)) { failed.push({ id: entry.id, error: '原路径校验未通过' }); continue }
    if (exists(entry.from)) { failed.push({ id: entry.id, error: '原位置已存在同名目录，未覆盖' }); continue }

    try {
      fs.mkdirSync(path.dirname(entry.from), { recursive: true })
      fs.renameSync(entry.dir, entry.from)
      // the index no longer mentions this id, so the refs recorded at delete
      // time are what gets written back
      restored.push({
        id: entry.id,
        path: entry.from,
        workspaceKeys: entry.workspaceKeys ?? [],
        archived: entry.archived === true,
        pinned: entry.pinned === true,
      })
    } catch (error) {
      failed.push({ id: entry.id, error: String(error?.message ?? error) })
    }
  }

  if (restored.length === 0) return { ok: false, error: failed[0]?.error ?? '没有可恢复的会话', failed }

  // the workspace record may have been deleted meanwhile; restore the archived
  // and pinned flags even when no workspace key survived
  const index = addIndexRefs(restored)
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
      // a batch that no longer holds sessions would otherwise linger as an empty
      // folder and be counted by trashList forever
      const batchDir = path.dirname(entry.dir)
      if (within(batchDir, TRASH_ROOT)) {
        const rest = fs.readdirSync(batchDir, { withFileTypes: true }).filter((item) => item.isDirectory())
        if (rest.length === 0) fs.rmSync(batchDir, { recursive: true, force: true })
      }
    } catch (error) {
      failed.push({ id: entry.id, error: String(error?.message ?? error) })
    }
  }
  return { ok: true, purged: removed.length, removed, failed }
}

/* -------------------------------------------------------------------- routes */

/**
 * The client keeps its own session list in memory. When we move folders around
 * behind its back it keeps showing the session until a restart, which reads as
 * "删除没生效". `ctx.sessions.refresh()` re-reads the list from disk and
 * `refreshProjections(id)` reloads one session's projection.
 *
 * The service is looked up lazily and never injected: adding `sessions` to
 * `inject` would stop this plugin from applying at all on a build that does not
 * expose it.
 */
let HOST_CTX = null
let SESSIONS_API = null

/**
 * cordis 会把没写进 `inject` 的服务藏起来，`ctx.get()` 也只认已声明的名字；
 * 想拿一个「有就用、没有也能跑」的服务，只能用 `ctx.inject(names, cb)`——
 * 回调里的子上下文才看得到那个服务，而插件本身不会因此卡住不加载。
 */
function bindSessionsApi(ctx) {
  try {
    if (typeof ctx.inject !== 'function') return false
    ctx.inject(['sessions'], (inner) => {
      try {
        const service = inner.sessions
        if (service !== null && typeof service === 'object') SESSIONS_API = service
      } catch { /* service collapsed */ }
    })
    return true
  } catch {
    return false
  }
}

function sessionsService() {
  if (SESSIONS_API !== null) return SESSIONS_API
  if (HOST_CTX === null) return null
  // 服务的正确取法是 ctx.get(名字)：cordis 会把没有写进 inject 的服务藏起来，
  // 直接读 ctx.sessions 拿到的永远是 undefined（实测 rc.3 就是这样）。
  try {
    if (typeof HOST_CTX.get === 'function') {
      const viaGet = HOST_CTX.get('sessions')
      if (viaGet !== null && typeof viaGet === 'object') return viaGet
    }
  } catch { /* 老版本没有 get() */ }
  try {
    const service = HOST_CTX.sessions
    return service !== null && typeof service === 'object' ? service : null
  } catch {
    return null
  }
}

async function syncClientList(ids = []) {
  const service = sessionsService()
  if (service === null) return { ok: false, reason: 'no-sessions-service' }

  const done = []
  const failed = []
  const tryCall = async (label, fn) => {
    try {
      await fn()
      done.push(label)
      return true
    } catch (error) {
      failed.push(`${label}: ${String(error?.message ?? error)}`)
      return false
    }
  }

  const refreshed = await tryCall('refresh', () => service.refresh()) 
  if (!refreshed && service.manager && typeof service.manager.refreshList === 'function') {
    await tryCall('manager.refreshList', () => service.manager.refreshList())
  }

  for (const id of ids) {
    if (typeof id !== 'string') continue
    if (typeof service.refreshProjections !== 'function') break
    await tryCall(id, () => service.refreshProjections(id))
  }

  return failed.length === 0 ? { ok: true, done } : { ok: false, done, error: failed[0], failed }
}
async function handleAction(request) {
  let payload = {}
  try {
    // refuse oversized bodies before pulling them into memory
    const declared = Number(request.headers?.get?.('content-length') ?? 0)
    if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
      return json(413, { ok: false, error: '请求过大' })
    }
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
    case 'trash': {
      const result = trashMany(payload.ids)
      if (result.ok === true) result.sync = await syncClientList(result.entries.map((entry) => entry.id))
      return json(200, result)
    }
    case 'trashList':
      return json(200, trashList())
    case 'restore': {
      const result = restoreMany(payload.ids)
      if (result.ok === true) result.sync = await syncClientList(result.entries.map((entry) => entry.id))
      return json(200, result)
    }
    case 'purge': {
      const result = purgeMany(payload.ids, payload.confirm)
      if (result.ok === true) result.sync = await syncClientList(result.removed ?? [])
      return json(200, result)
    }
    case 'sync':
      return json(200, { ok: true, sync: await syncClientList(Array.isArray(payload.ids) ? payload.ids : []) })
    case 'mount': {
      // Diagnostics only: the client reports which slot names it managed to
      // mount, so a "panel is missing" report can be traced without devtools.
      try {
        fs.mkdirSync(CACHE_DIR, { recursive: true })
        const slots = Array.isArray(payload.slots) ? payload.slots.slice(0, 40).map(String) : []
        fs.writeFileSync(path.join(CACHE_DIR, 'mount.json'), JSON.stringify({
          at: new Date().toISOString(),
          panel: typeof payload.panel === 'string' ? payload.panel : null,
          sidebar: typeof payload.sidebar === 'string' ? payload.sidebar : null,
          sessionMenu: typeof payload.sessionMenu === 'string' ? payload.sessionMenu : null,
          diagnostics: payload.diagnostics ?? null,
          slots,
          error: typeof payload.error === 'string' ? payload.error.slice(0, 500) : null,
        }, null, 2), 'utf8')
      } catch { /* best effort */ }
      return json(200, { ok: true })
    }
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
      const dispose = ctx.effect(() => ctx.connection.fetch.register(options), `mrbisnb-session-cleaner: ${spec.path}`)
      return { ok: true, dispose }
    } catch (error) {
      lastError = error
    }
  }
  return { ok: false, error: String(lastError?.message ?? lastError) }
}

export function apply(ctx) {
  HOST_CTX = ctx
  bindSessionsApi(ctx)
  // 启动时先探一次 sessions 服务：能不能拿到、有没有 refresh，直接写进诊断
  // 文件。没有它，「删除后客户端列表不刷新」只能在界面上靠眼睛猜。
  const sessionsProbe = (() => {
    const service = sessionsService()
    if (service === null) return { found: false }
    // 把服务的真实形状写下来：不同版本挂的方法不一样，翻文档不如直接看。
    const describe = (target) => {
      if (target === null || typeof target !== 'object') return null
      try {
        const names = new Set(Object.keys(target))
        let proto = Object.getPrototypeOf(target)
        for (let depth = 0; depth < 3 && proto !== null && proto !== Object.prototype; depth += 1) {
          for (const key of Object.getOwnPropertyNames(proto)) names.add(key)
          proto = Object.getPrototypeOf(proto)
        }
        return [...names].filter((key) => key !== 'constructor').slice(0, 40)
      } catch {
        return null
      }
    }
    const has = (target, key) => {
      try { return target !== null && target !== undefined && typeof target[key] === 'function' } catch { return false }
    }
    const list = (() => { try { return service.list } catch { return undefined } })()
    const manager = (() => { try { return service.manager } catch { return undefined } })()
    return {
      found: true,
      refresh: has(service, 'refresh'),
      refreshProjections: has(service, 'refreshProjections'),
      keys: describe(service),
      candidates: {
        'service.refresh': has(service, 'refresh'),
        'service.reload': has(service, 'reload'),
        'service.refreshList': has(service, 'refreshList'),
        'service.list.refresh': has(list, 'refresh'),
        'service.list.reload': has(list, 'reload'),
        'service.list.refreshList': has(list, 'refreshList'),
        'service.manager.refreshList': has(manager, 'refreshList'),
        'service.manager.refresh': has(manager, 'refresh'),
      },
      listKeys: describe(list),
      managerKeys: describe(manager),
      // 把所有已注册的服务名也记下来：真正能重载列表的那个门面未必叫 sessions。
      serviceNames: (() => {
        const attempts = [
          () => HOST_CTX.root?.reflect?.store,
          () => HOST_CTX.root?.store,
          () => HOST_CTX.reflect?.store,
        ]
        for (const attempt of attempts) {
          try {
            const store = attempt()
            if (store instanceof Map) return [...store.keys()].slice(0, 200)
            if (store !== null && typeof store === 'object') return Object.keys(store).slice(0, 200)
          } catch { /* try the next shape */ }
        }
        return null
      })(),
    }
  })()

  // Record that the host half really mounted. When the panel never shows up,
  // "did the host load us at all?" is the first question, and there is no log
  // to answer it from the outside.
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true })
    fs.writeFileSync(path.join(CACHE_DIR, 'mount-host.json'), JSON.stringify({
      at: new Date().toISOString(),
      version: PLUGIN_VERSION,
      node: process.version,
      dshHome: DSH_HOME,
      routes: [SCAN_PATH, ACTION_PATH],
      sessions: sessionsProbe,
    }, null, 2), 'utf8')
  } catch { /* diagnostics only */ }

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
      name: '__MRBISNB_SESSION_CLEANER__',
      value: { routePath: SCAN_PATH, actionPath: ACTION_PATH },
    })
  })

  // 服务是异步就绪的：apply 当下未必已经绑上，晚两秒再写一次真实形状，
  // 免得诊断文件里记的是「还没准备好」的假结论。
  const timer = setTimeout(() => {
    try {
      const service = sessionsService()
      const keys = (() => {
        if (service === null) return null
        try { return Object.keys(service).slice(0, 40) } catch { return null }
      })()
      fs.writeFileSync(path.join(CACHE_DIR, 'sessions-probe.json'), JSON.stringify({
        at: new Date().toISOString(),
        bound: SESSIONS_API !== null,
        found: service !== null,
        keys,
        hasRefresh: typeof service?.refresh === 'function',
        hasRefreshProjections: typeof service?.refreshProjections === 'function',
        hasManager: service?.manager !== undefined,
      }, null, 2), 'utf8')
    } catch { /* diagnostics only */ }
  }, 2500)
  timer.unref?.()
}

/**
 * Hooks for the offline audit and test scripts. Nothing in the client uses them;
 * they exist so `scripts/audit.mjs` can look at the same code the panel runs
 * instead of re-implementing the rules.
 */
export const __internal = {
  scan,
  detail,
  trashList,
  trashMany,
  restoreMany,
  purgeMany,
  readIndex,
  sessionRoots,
  indexFile,
  sessionDirOf,
  kindOf,
  sessionKind,
  titleFromEvents,
  transcriptOf,
  paths: { HOME, DSH_HOME, TRASH_ROOT, CACHE_FILE, EXPORT_DIR, WORKSPACE_JSON },
}