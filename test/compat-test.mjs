/**
 * Compatibility harness: builds throwaway DSH homes in several layouts and
 * drives the plugin through its own HTTP routes with a stub cordis context.
 *
 *   node compat-test.js
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import os from 'node:os'

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-compat-'))

const results = []
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  — ${detail}`}`)
}

/** One synthetic session file in the requested on-disk format. */
function writeSession(dir, { id, title, format, version = 4, archived = false }) {
  fs.mkdirSync(dir, { recursive: true })
  const events = [
    { type: 'session', id, version, createdAt: new Date('2026-12-01T10:00:00Z').toISOString(), cwd: 'C:\\work\\demo', origin: 'user' },
    { type: 'user/message', data: { content: [{ type: 'text', text: title }] } },
    { type: 'assistant/message', data: { model: 'qwen3.8-flash', content: [{ type: 'text', text: 'ok' }] } },
    { type: 'tool/call', data: { toolName: 'shell' } },
  ]
  const text = `${events.map((event) => JSON.stringify(event)).join('\n')}\n`

  let name
  let bytes
  if (format === 'zstd') {
    name = `session.v${version}.jsonl.zstd`
    // two concatenated frames, the way the real client appends
    const half = Math.floor(events.length / 2)
    const first = `${events.slice(0, half).map((event) => JSON.stringify(event)).join('\n')}\n`
    const second = `${events.slice(half).map((event) => JSON.stringify(event)).join('\n')}\n`
    bytes = Buffer.concat([zlib.zstdCompressSync(Buffer.from(first, 'utf8')), zlib.zstdCompressSync(Buffer.from(second, 'utf8'))])
  } else if (format === 'gz') {
    name = `session.v${version}.jsonl.gz`
    bytes = zlib.gzipSync(Buffer.from(text, 'utf8'))
  } else if (format === 'json') {
    name = 'session.json'
    bytes = Buffer.from(JSON.stringify({ events }), 'utf8')
  } else {
    name = 'session.jsonl'
    bytes = Buffer.from(text, 'utf8')
  }
  fs.writeFileSync(path.join(dir, name), bytes)
  return { id, archived }
}

const IDS = {
  v4: 'session-11111111-1111-4111-8111-111111111111',
  v3: 'session-22222222-2222-4222-8222-222222222222',
  plain: 'session-33333333-3333-4333-8333-333333333333',
  gz: 'session-44444444-4444-4444-8444-444444444444',
  doc: 'session-55555555-5555-4555-8555-555555555555',
}

/** Build one fixture home; `shape` picks the workspace index layout. */
function makeHome(shape) {
  const home = path.join(ROOT, `home-${shape}`)
  const sessions = path.join(home, 'sessions')
  writeSession(path.join(sessions, 'alpha-workspace', IDS.v4), { id: IDS.v4, title: '当前版本的会话', format: 'zstd' })
  writeSession(path.join(sessions, 'alpha-workspace', IDS.v3), { id: IDS.v3, title: '旧版本号 v3 的会话', format: 'zstd', version: 3 })
  writeSession(path.join(sessions, 'legacy-workspace', IDS.plain), { id: IDS.plain, title: '纯 jsonl 老会话', format: 'plain' })
  writeSession(path.join(sessions, 'legacy-workspace', IDS.gz), { id: IDS.gz, title: 'gzip 老会话', format: 'gz' })
  writeSession(path.join(sessions, 'legacy-workspace', IDS.doc), { id: IDS.doc, title: '整份 json 的会话', format: 'json' })

  fs.mkdirSync(path.join(home, 'storages'), { recursive: true })
  const index = path.join(home, 'storages', 'workspace.json')
  const wsA = 'aaaaaaaa-0000-4000-8000-000000000001'
  const wsB = 'bbbbbbbb-0000-4000-8000-000000000002'

  if (shape === 'v2') {
    fs.writeFileSync(index, JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { archivedSessionIds: [IDS.gz], pinnedSessionIds: [] },
      tables: { workspaces: {
        [wsA]: { path: 'C:\\work\\alpha', title: 'Alpha 工作区', sessionIds: [IDS.v4, IDS.v3], createdAt: 1, updatedAt: 2 },
        [wsB]: { path: 'C:\\work\\legacy', title: '旧版工作区', sessionIds: [IDS.plain, IDS.gz, IDS.doc], createdAt: 1, updatedAt: 2 },
      } },
    }, null, 2))
  } else if (shape === 'array') {
    fs.writeFileSync(index, JSON.stringify({
      workspaces: [
        { id: wsA, title: 'Alpha 工作区', sessionIds: [IDS.v4, IDS.v3] },
        { id: wsB, title: '旧版工作区', sessionIds: [IDS.plain, IDS.gz, IDS.doc], archivedSessionIds: [IDS.gz] },
      ],
      archivedSessionIds: [],
    }, null, 2))
  } else {
    fs.writeFileSync(index, JSON.stringify({
      [wsA]: { title: 'Alpha 工作区', sessionIds: [IDS.v4, IDS.v3] },
      [wsB]: { title: '旧版工作区', sessionIds: [IDS.plain, IDS.gz, IDS.doc], archivedSessionIds: [IDS.gz] },
    }, null, 2))
  }
  return home
}

/** Minimal cordis context: only what this plugin actually touches. */
function makeContext({ rejectRequestBody = false } = {}) {
  const routes = new Map()
  const ctx = {
    effect(fn) {
      fn()
      return { dispose() {} }
    },
    on() {},
    connection: {
      fetch: {
        register(spec) {
          if (rejectRequestBody && spec.requestBody !== undefined) throw new Error('unknown option: requestBody')
          routes.set(spec.path, spec)
          return { dispose() {} }
        },
      },
    },
  }
  return { ctx, routes }
}

const call = async (routes, route, { method = 'GET', body } = {}) => {
  const spec = routes.get(route)
  if (spec === undefined) throw new Error(`route not registered: ${route}`)
  const request = new Request(`http://127.0.0.1${route}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const response = await spec.fetch(request)
  return response.json()
}

async function withHome(home) {
  process.env.DSH_HOME = home
  const stamp = Date.now().toString(36)
  const module = await import(`../index.js?v=${stamp}`)
  const { ctx, routes } = makeContext()
  module.apply(ctx)
  return { routes, module }
}

async function main() {
  for (const shape of ['v2', 'array', 'flat']) {
    const home = makeHome(shape)
    const { routes } = await withHome(home)

    const scan = await call(routes, '/api/dsh-session-cleaner/scan')
    check(`[${shape}] 五种历史格式全部扫到`, scan.total === 5, `total=${scan.total}`)
    check(`[${shape}] 索引形态识别`, scan.compat.indexShape === shape, `shape=${scan.compat.indexShape}`)
    check(`[${shape}] zstd 可用`, scan.compat.zstd === true)

    const titles = Object.fromEntries(scan.sessions.map((item) => [item.id, item.title]))
    check(`[${shape}] zstd v4 标题`, titles[IDS.v4] === '当前版本的会话', titles[IDS.v4])
    check(`[${shape}] zstd v3 标题`, titles[IDS.v3] === '旧版本号 v3 的会话', titles[IDS.v3])
    check(`[${shape}] 纯 jsonl 标题`, titles[IDS.plain] === '纯 jsonl 老会话', titles[IDS.plain])
    check(`[${shape}] gzip 标题`, titles[IDS.gz] === 'gzip 老会话', titles[IDS.gz])
    check(`[${shape}] 整份 json 标题`, titles[IDS.doc] === '整份 json 的会话', titles[IDS.doc])

    const workspaces = Object.fromEntries(scan.sessions.map((item) => [item.id, item.workspaceTitle]))
    check(`[${shape}] 工作区名映射`, workspaces[IDS.v4] === 'Alpha 工作区' && workspaces[IDS.plain] === '旧版工作区', `${workspaces[IDS.v4]} / ${workspaces[IDS.plain]}`)

    const archived = scan.sessions.filter((item) => item.archived).map((item) => item.id)
    check(`[${shape}] 归档标记`, archived.length === 1 && archived[0] === IDS.gz, archived.join(','))

    // delete → restore → check the index kept its original shape
    const before = JSON.parse(fs.readFileSync(path.join(home, 'storages', 'workspace.json'), 'utf8'))
    const trash = await call(routes, '/api/dsh-session-cleaner/action', { method: 'POST', body: { action: 'trash', ids: [IDS.v3] } })
    check(`[${shape}] 删除进入回收站`, trash.ok === true && trash.moved === 1, JSON.stringify(trash.failed))
    const afterDelete = JSON.parse(fs.readFileSync(path.join(home, 'storages', 'workspace.json'), 'utf8'))
    const shapeKept = JSON.stringify(Object.keys(afterDelete).sort()) === JSON.stringify(Object.keys(before).sort())
    check(`[${shape}] 删除后索引结构不变`, shapeKept, Object.keys(afterDelete).join(','))

    const stillThere = await call(routes, '/api/dsh-session-cleaner/scan')
    check(`[${shape}] 删除后剩 4 个`, stillThere.total === 4, `total=${stillThere.total}`)
    const noDangling = JSON.stringify(afterDelete).includes(IDS.v3) === false
    check(`[${shape}] 索引里无残留引用`, noDangling)

    const restore = await call(routes, '/api/dsh-session-cleaner/action', { method: 'POST', body: { action: 'restore', ids: [IDS.v3] } })
    check(`[${shape}] 恢复成功`, restore.ok === true && restore.restored === 1, JSON.stringify(restore.failed))
    const afterRestore = await call(routes, '/api/dsh-session-cleaner/scan')
    const restoredTitle = afterRestore.sessions.find((item) => item.id === IDS.v3)?.title
    check(`[${shape}] 恢复后标题仍在`, restoredTitle === '旧版本号 v3 的会话', String(restoredTitle))
    const refBack = JSON.stringify(JSON.parse(fs.readFileSync(path.join(home, 'storages', 'workspace.json'), 'utf8'))).includes(IDS.v3)
    check(`[${shape}] 恢复后引用写回`, refBack)
  }

  // an old build that rejects the requestBody option must still register
  {
    const home = makeHome('v2')
    process.env.DSH_HOME = home
    const stamp = Date.now().toString(36)
    const module = await import(`../index.js?v=${stamp}b`)
    const { ctx, routes } = makeContext({ rejectRequestBody: true })
    module.apply(ctx)
    check('旧版本拒绝 requestBody 时仍能注册路由', routes.size === 2, `routes=${routes.size}`)
    const scan = await call(routes, '/api/dsh-session-cleaner/scan')
    check('旧版本下扫描可用', scan.ok === true && scan.total === 5, `total=${scan.total}`)
    const trash = await call(routes, '/api/dsh-session-cleaner/action', { method: 'POST', body: { action: 'trash', ids: [IDS.v4] } })
    check('旧版本下删除可用', trash.ok === true, JSON.stringify(trash.failed))
    const purge = await call(routes, '/api/dsh-session-cleaner/action', { method: 'POST', body: { action: 'purge', ids: [IDS.v4], confirm: 'DELETE' } })
    check('旧版本下永久删除可用', purge.ok === true && purge.purged === 1)
  }

  // a home with no workspace index at all must still list everything
  {
    const home = path.join(ROOT, 'home-noindex')
    const sessions = path.join(home, 'sessions')
    writeSession(path.join(sessions, 'only-workspace', IDS.v4), { id: IDS.v4, title: '无索引场景', format: 'zstd' })
    const { routes } = await withHome(home)
    const scan = await call(routes, '/api/dsh-session-cleaner/scan')
    check('没有索引文件也能列出会话', scan.ok === true && scan.total === 1, `total=${scan.total} shape=${scan.compat.indexShape}`)
    check('没有索引时工作区名退回目录名', scan.sessions[0].workspaceTitle === 'only-workspace', `"${scan.sessions[0].workspaceTitle}"`)
  }

  const failed = results.filter((item) => !item.pass)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  if (failed.length > 0) process.exitCode = 1
  fs.rmSync(ROOT, { recursive: true, force: true })
}

main().catch((error) => {
  console.error('harness crashed:', error)
  process.exitCode = 1
})
