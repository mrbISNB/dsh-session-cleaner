import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import zlib from 'node:zlib'

const HOME = 'C:\\Users\\Administrator\\.dsh'
const SESS = path.join(HOME, 'sessions')
const WS = '--D-Documents-deepseek-harness-default-workspace--'
const FAKE = 'session-deadbeef-0000-4000-8000-0123456789ab'
const STALE = 'session-00000000-0000-4000-8000-00000000c0ffee'
const IDX = path.join(HOME, 'storages', 'workspace.json')

const sha = (buf) => crypto.createHash('sha1').update(buf).digest('hex')

function fingerprint() {
  const map = {}
  for (const ws of fs.readdirSync(SESS)) {
    const wsDir = path.join(SESS, ws)
    if (!fs.statSync(wsDir).isDirectory()) continue
    for (const id of fs.readdirSync(wsDir)) {
      const dir = path.join(wsDir, id)
      if (!fs.statSync(dir).isDirectory()) continue
      for (const f of fs.readdirSync(dir)) {
        const p = path.join(dir, f)
        if (fs.statSync(p).isFile()) map[`${ws}/${id}/${f}`] = sha(fs.readFileSync(p))
      }
    }
  }
  return map
}

// --- CDP plumbing -------------------------------------------------------
const list = await (await fetch('http://127.0.0.1:9222/json/list')).json()
const page = list.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let seq = 0
const pending = new Map()
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
})
await new Promise((r) => ws.addEventListener('open', r))
const send = (method, params = {}) => new Promise((resolve) => {
  const mid = ++seq
  pending.set(mid, resolve)
  ws.send(JSON.stringify({ id: mid, method, params }))
})
const evaluate = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 180000 })
  if (res.result?.exceptionDetails) return { error: res.result.exceptionDetails.exception?.description || res.result.exceptionDetails.text }
  return res.result?.result?.value
}
const api = (body) => evaluate(`(async () => {
  const r = await fetch('/api/mrbisnb-session-cleaner/action', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: ${JSON.stringify(JSON.stringify(body))}
  })
  return { status: r.status, body: await r.json() }
})()`)
const scan = () => evaluate(`(async () => {
  const j = await (await fetch('/api/mrbisnb-session-cleaner/scan')).json()
  const hit = j.sessions.find(s => s.id === ${JSON.stringify(FAKE)})
  return { total: j.sessions.length, found: !!hit, title: hit?.title ?? null }
})()`)
const ok = (label, cond, extra = '') => console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  — ' + extra : ''}`)

// --- 1. clear leftovers from the aborted run ----------------------------
const staleDir = path.join(SESS, WS, STALE)
if (fs.existsSync(staleDir)) { fs.rmSync(staleDir, { recursive: true, force: true }); console.log('cleared stale fake in sessions') }

const tl0 = await api({ action: 'trashList' })
for (const entry of tl0.body?.entries ?? []) {
  makeCleanup: {
    if (entry.id === FAKE || entry.id === STALE) {
      const res = await api({ action: 'purge', ids: [entry.id], confirm: 'DELETE' })
      console.log('purged leftover', entry.id, res.body?.ok)
    }
  }
}
const tl1 = await api({ action: 'trashList' })
console.log('trash now:', tl1.body?.entries?.length ?? '?', 'entries')

const idxBefore = sha(fs.readFileSync(IDX))
const before = fingerprint()
console.log('baseline files:', Object.keys(before).length, '(expect 265)')

// --- 2. fresh fake, full cycle -----------------------------------------
const frame1 = JSON.stringify({ type: 'session', version: 4, id: FAKE, createdAt: Date.now(), cwd: 'D:\\Documents\\deepseek-harness\\default-workspace' })
const frame2 = JSON.stringify({ type: 'user/message', data: { content: [{ type: 'text', text: '兼容性演练：这是假会话' }] } })
const zstd = (s) => zlib.zstdCompressSync(Buffer.from(s + '\n'))
const buf = Buffer.concat([zstd(frame1), zstd(frame2)])
const fakeDir = path.join(SESS, WS, FAKE)
fs.mkdirSync(fakeDir, { recursive: true })
fs.writeFileSync(path.join(fakeDir, 'session.v4.jsonl.zstd'), buf)
const fakeSha = sha(buf)

const s1 = await scan()
ok('与真实 265 个会话共存时能扫到假会话', s1.total === 266 && s1.found && s1.title === '兼容性演练：这是假会话', JSON.stringify(s1))

const t1 = await api({ action: 'trash', ids: [FAKE] })
ok('移入回收站', t1.body?.ok === true && t1.body?.moved === 1)
const s2 = await scan()
ok('列表里少了一个', s2.total === 265)
const tl2 = await api({ action: 'trashList' })
const listed = (tl2.body?.entries ?? []).find((e) => e.id === FAKE)
ok('回收站列出该会话且带回引用字段', !!listed && Array.isArray(listed.workspaceKeys), listed ? JSON.stringify({ keys: listed.workspaceKeys, archived: listed.archived, from: listed.from }) : '')

const r1 = await api({ action: 'restore', ids: [FAKE] })
ok('恢复成功', r1.body?.ok === true && r1.body?.restored === 1)
const back = path.join(fakeDir, 'session.v4.jsonl.zstd')
ok('恢复后内容逐字节一致', fs.existsSync(back) && sha(fs.readFileSync(back)) === fakeSha)
ok('恢复后索引与演练前一致', sha(fs.readFileSync(IDX)) === idxBefore)
const s3 = await scan()
ok('恢复后又能扫到', s3.total === 266 && s3.title === '兼容性演练：这是假会话')

const t2 = await api({ action: 'trash', ids: [FAKE] })
ok('再次移入回收站', t2.body?.ok === true)
const p1 = await api({ action: 'purge', ids: [FAKE], confirm: 'delete' })
ok('小写口令被拒', p1.body?.ok === false, String(p1.body?.error ?? ''))
const stillThere = (await api({ action: 'trashList' })).body?.entries?.some((e) => e.id === FAKE)
ok('被拒后仍在回收站', stillThere === true)
const p2 = await api({ action: 'purge', ids: [FAKE], confirm: 'DELETE' })
ok('DELETE 口令才放行', p2.body?.ok === true && p2.body?.purged === 1, JSON.stringify(p2.body).slice(0, 120))
const afterPurge = (await api({ action: 'trashList' })).body?.entries?.some((e) => e.id === FAKE)
ok('永久删除后回收站为 0', afterPurge === false)

// --- 3. integrity ------------------------------------------------------
const after = fingerprint()
const gone = Object.keys(before).filter((k) => !(k in after))
const changed = Object.keys(before).filter((k) => k in after && after[k] !== before[k])
const added = Object.keys(after).filter((k) => !(k in before))
ok('真实会话无一丢失', gone.length === 0, gone.slice(0, 4).join(','))
ok('真实会话无一被改', changed.length === 0, changed.slice(0, 4).join(','))
ok('无残留文件', added.length === 0, added.slice(0, 4).join(','))
ok('索引文件始终未动', sha(fs.readFileSync(IDX)) === idxBefore)
ok('总文件数回到 265', Object.keys(after).length === 265, String(Object.keys(after).length))

ws.close()