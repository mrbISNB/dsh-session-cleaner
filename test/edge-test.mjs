/**
 * Regression tests for the bugs found in the 2026-12-08 audit.
 *
 * Each block reproduces the failure that was observed in real data before the
 * fix, so a future refactor cannot quietly bring it back.
 *
 *   node test/edge-test.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import os from 'node:os'

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-edge-'))

const results = []
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  — ${detail}`}`)
}

/** Session file whose events are given verbatim, zstd-framed like the client. */
function writeSession(dir, id, events, { frames = 1, name = 'session.v4.jsonl.zstd' } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  const lines = events.map((event) => JSON.stringify(event))
  const parts = []
  const per = Math.ceil(lines.length / frames)
  for (let i = 0; i < lines.length; i += per) {
    parts.push(zlib.zstdCompressSync(Buffer.from(`${lines.slice(i, i + per).join('\n')}\n`, 'utf8')))
  }
  fs.writeFileSync(path.join(dir, name), Buffer.concat(parts.length > 0 ? parts : [zlib.zstdCompressSync(Buffer.from('\n'))]))
}

const baseEvent = (id) => ({ type: 'session', id, version: 4, createdAt: '2026-12-01T10:00:00Z', cwd: 'C:\\work', origin: 'user' })

async function load(home, extra = {}) {
  process.env.DSH_HOME = home
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  const module = await import(`../index.js?v=${stamp}`)
  const routes = new Map()
  module.apply({
    effect: (fn) => { fn(); return () => {} },
    on: () => {},
    connection: { fetch: { register: (spec) => { routes.set(spec.path, spec); return () => {} } } },
    ...extra,
  })
  const call = async (route, body) => {
    const spec = routes.get(route)
    const request = new Request(`http://x${route}`, body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const response = await spec.fetch(request)
    return { status: response.status, body: await response.json() }
  }
  return { module, call }
}

async function main() {
  // ---------------------------------------------------------------- 1. 标题
  {
    const home = path.join(ROOT, 'titles')
    const sessions = path.join(home, 'sessions')
    const botId = 'session-aaaaaaaa-0000-4000-8000-000000000001'
    const renameId = 'session-bbbbbbbb-0000-4000-8000-000000000002'

    // 只有 session/title，没有任何 user/message —— 机器人、任务类会话就是这样
    writeSession(path.join(sessions, '--C-Users-Administrator-.dsh-bot-workspace--', botId), botId, [
      baseEvent(botId),
      { type: 'permission/preset', data: {} },
      { type: 'session/title', data: { title: 'Chief', source: { kind: 'user' } } },
    ])
    // 改过名的会话：最后一个 session/title 才是当前名字
    writeSession(path.join(sessions, 'alpha', renameId), renameId, [
      baseEvent(renameId),
      { type: 'user/message', data: { content: [{ type: 'text', text: '第一句用户消息' }] } },
      { type: 'session/title', data: { title: '旧名字' } },
      { type: 'session/title', data: { title: '新名字' } },
    ])

    const { call } = await load(home)
    const scan = await call('/api/mrbisnb-session-cleaner/scan')
    const byId = Object.fromEntries(scan.body.sessions.map((item) => [item.id, item]))
    check('只有 session/title 的会话也有标题', byId[botId]?.title === 'Chief', String(byId[botId]?.title))
    check('改名后取最后一个标题', byId[renameId]?.title === '新名字', String(byId[renameId]?.title))
    check('机器人工作区名解码成路径', byId[botId]?.workspaceTitle === 'C:\\Users\\Administrator\\.dsh\\bot\\workspace', String(byId[botId]?.workspaceTitle))
    check('普通工作区名不被改写', byId[renameId]?.workspaceTitle === 'alpha', String(byId[renameId]?.workspaceTitle))

    // 只有会话头的空会话：不算“读不出标题”，前端显示（空会话）
    const stubId = 'session-cccccccc-0000-4000-8000-0000000000aa'
    writeSession(path.join(sessions, 'alpha', stubId), stubId, [baseEvent(stubId)])
    const again = await call('/api/mrbisnb-session-cleaner/scan')
    const stub = again.body.sessions.find((item) => item.id === stubId)
    check('空会话被单独标记', stub?.empty === true && stub?.title === '', `empty=${stub?.empty}`)
    check('有内容的会话不会被标成空会话', again.body.sessions.find((item) => item.id === renameId)?.empty === false)

    // 第二次扫描不应再写缓存文件
    const cacheFile = path.join(home, 'storages', 'mrbisnb-session-cleaner', 'titles.json')
    const first = fs.statSync(cacheFile).mtimeMs
    await new Promise((resolve) => setTimeout(resolve, 30))
    await call('/api/mrbisnb-session-cleaner/scan')
    check('内容没变时不重复写缓存', fs.statSync(cacheFile).mtimeMs === first)
  }

  // ------------------------------------------------------------- 2. 空批次
  {
    const home = path.join(ROOT, 'purge')
    const id = 'session-cccccccc-0000-4000-8000-000000000003'
    const ws = 'alpha'
    const home2 = home
    writeSession(path.join(home2, 'sessions', ws, id), id, [baseEvent(id), { type: 'user/message', data: { content: [{ type: 'text', text: '要删掉的会话' }] } }])
    fs.mkdirSync(path.join(home2, 'storages'), { recursive: true })
    fs.writeFileSync(path.join(home2, 'storages', 'workspace.json'), JSON.stringify({ tables: { workspaces: { w1: { title: 'A', sessionIds: [id] } } }, global: {} }))

    const { call } = await load(home)
    await call('/api/mrbisnb-session-cleaner/action', { action: 'trash', ids: [id] })
    const purged = await call('/api/mrbisnb-session-cleaner/action', { action: 'purge', ids: [id], confirm: 'DELETE' })
    check('永久删除成功', purged.body.ok === true && purged.body.purged === 1, JSON.stringify(purged.body.failed))
    const trash = await call('/api/mrbisnb-session-cleaner/action', { action: 'trashList' })
    check('清空后不留下空批次目录', trash.body.total === 0 && trash.body.batches === 0, `total=${trash.body.total} batches=${trash.body.batches}`)
  }

  // ------------------------------------------- 3. 恢复时的两条安全阀
  {
    const home = path.join(ROOT, 'restore')
    const id = 'session-dddddddd-0000-4000-8000-000000000004'
    const sessions = path.join(home, 'sessions')
    writeSession(path.join(sessions, 'alpha', id), id, [baseEvent(id), { type: 'user/message', data: { content: [{ type: 'text', text: '恢复安全阀' }] } }])
    fs.mkdirSync(path.join(home, 'storages'), { recursive: true })
    fs.writeFileSync(path.join(home, 'storages', 'workspace.json'), JSON.stringify({ tables: { workspaces: { w1: { title: 'A', sessionIds: [id] } } }, global: {} }))

    const { call } = await load(home)
    await call('/api/mrbisnb-session-cleaner/action', { action: 'trash', ids: [id] })

    // 3a. 批次缺少 manifest：应当拒绝，而不是悄悄恢复到一个看不见的位置
    const batchDir = fs.readdirSync(path.join(home, 'session-trash')).map((name) => path.join(home, 'session-trash', name))[0]
    fs.rmSync(path.join(batchDir, 'manifest.json'), { force: true })
    const noManifest = await call('/api/mrbisnb-session-cleaner/action', { action: 'restore', ids: [id] })
    check('缺 manifest 时拒绝恢复并说明原因', noManifest.body.ok === false && /manifest/u.test(noManifest.body.error ?? ''), String(noManifest.body.error).slice(0, 60))
    check('拒绝后会话仍完整留在回收站', fs.existsSync(path.join(batchDir, id)))

    // 3b. 原根已不是会话根：也应当拒绝（否则恢复到一个客户端不读的目录＝事实失联）
    const manifest = { at: Date.now(), entries: [{ id, from: path.join(home, 'moved-away', 'alpha', id), workspace: 'alpha', workspaceKeys: ['w1'], archived: false, pinned: false, at: Date.now() }] }
    fs.writeFileSync(path.join(batchDir, 'manifest.json'), JSON.stringify(manifest), 'utf8')
    const deadRoot = await call('/api/mrbisnb-session-cleaner/action', { action: 'restore', ids: [id] })
    check('原根不在会话根列表里时拒绝恢复', deadRoot.body.ok === false && /不再是本机的会话目录/u.test(deadRoot.body.error ?? ''), String(deadRoot.body.error).slice(0, 60))
    check('拒绝后没有在半路造出目录', !fs.existsSync(path.join(home, 'moved-away')))

    // 3c. 正常路径仍然能恢复
    fs.writeFileSync(path.join(batchDir, 'manifest.json'), JSON.stringify({ at: Date.now(), entries: [{ id, from: path.join(sessions, 'alpha', id), workspace: 'alpha', workspaceKeys: ['w1'], archived: false, pinned: false, at: Date.now() }] }), 'utf8')
    const good = await call('/api/mrbisnb-session-cleaner/action', { action: 'restore', ids: [id] })
    check('正常恢复仍然可用', good.body.ok === true && good.body.restored === 1, JSON.stringify(good.body.failed))
  }

  // --------------------------------- 4. 非 v2 索引里的归档标记要能还原
  for (const shape of ['array', 'flat']) {
    const home = path.join(ROOT, `flags-${shape}`)
    const id = 'session-eeeeeeee-0000-4000-8000-000000000005'
    const sessions = path.join(home, 'sessions')
    writeSession(path.join(sessions, 'alpha', id), id, [baseEvent(id), { type: 'user/message', data: { content: [{ type: 'text', text: '归档会话' }] } }])
    fs.mkdirSync(path.join(home, 'storages'), { recursive: true })
    const index = path.join(home, 'storages', 'workspace.json')
    if (shape === 'array') {
      fs.writeFileSync(index, JSON.stringify({ workspaces: [{ id: 'w1', title: 'A', sessionIds: [id] }], archivedSessionIds: [id] }))
    } else {
      fs.writeFileSync(index, JSON.stringify({ w1: { title: 'A', sessionIds: [id], archivedSessionIds: [id] } }))
    }

    const { call } = await load(home)
    const before = await call('/api/mrbisnb-session-cleaner/scan')
    check(`[${shape}] 删除前是已归档`, before.body.sessions[0]?.archived === true)
    await call('/api/mrbisnb-session-cleaner/action', { action: 'trash', ids: [id] })
    await call('/api/mrbisnb-session-cleaner/action', { action: 'restore', ids: [id] })
    const after = await call('/api/mrbisnb-session-cleaner/scan')
    check(`[${shape}] 恢复后归档标记回来`, after.body.sessions[0]?.archived === true, `archived=${after.body.sessions[0]?.archived}`)
    const indexAfter = fs.readFileSync(index, 'utf8')
    check(`[${shape}] 索引仍是合法 JSON 且引用了会话`, JSON.parse(indexAfter) !== null && indexAfter.includes(id))
  }

  // --------------------------------------------- 5. 导出文件名精确到秒
  {
    const home = path.join(ROOT, 'export')
    const id = 'session-ffffffff-0000-4000-8000-000000000006'
    writeSession(path.join(home, 'sessions', 'alpha', id), id, [baseEvent(id), { type: 'user/message', data: { content: [{ type: 'text', text: '导出测试' }] } }])
    fs.mkdirSync(path.join(home, 'Downloads'), { recursive: true })
    const { call } = await load(home)
    const first = await call('/api/mrbisnb-session-cleaner/action', { action: 'export' })
    await new Promise((resolve) => setTimeout(resolve, 1100))
    const second = await call('/api/mrbisnb-session-cleaner/action', { action: 'export' })
    check('同一分钟内两次导出不会覆盖', first.body.path !== second.body.path, `${path.basename(first.body.path)} vs ${path.basename(second.body.path)}`)
    check('导出内容仍然完整', second.body.rows === 1 && fs.existsSync(second.body.path))
  }

  // --------------------------- 6. 索引备份不会无限堆积
  {
    const home = path.join(ROOT, 'backups')
    const sessions = path.join(home, 'sessions')
    const ids = []
    for (let i = 1; i <= 14; i += 1) {
      const id = `session-99999999-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`
      ids.push(id)
      writeSession(path.join(sessions, 'alpha', id), id, [baseEvent(id), { type: 'user/message', data: { content: [{ type: 'text', text: `会话 ${i}` }] } }])
    }
    fs.mkdirSync(path.join(home, 'storages'), { recursive: true })
    fs.writeFileSync(path.join(home, 'storages', 'workspace.json'), JSON.stringify({ tables: { workspaces: { w1: { title: 'A', sessionIds: ids } } }, global: {} }))

    const { call } = await load(home)
    for (const id of ids) await call('/api/mrbisnb-session-cleaner/action', { action: 'trash', ids: [id] })
    const backups = fs.readdirSync(path.join(home, 'storages')).filter((name) => name.startsWith('workspace.json.bak-stamp-'))
    check('索引备份最多保留 10 份', backups.length <= 10, `${backups.length} 份`)
  }

  // ------------------------------------- 7. 超大请求体在读入前就被拒绝
  {
    const home = path.join(ROOT, 'toobig')
    fs.mkdirSync(path.join(home, 'sessions'), { recursive: true })
    const { module, call } = await load(home)
    const big = JSON.stringify({ action: 'trash', ids: Array.from({ length: 40000 }, (_, i) => `session-${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`) })
    check('构造的请求体确实超大', big.length > 256 * 1024, `${Math.round(big.length / 1024)} KB`)
    check('内部入口已导出供审计使用', typeof module.__internal?.trashMany === 'function')
    const res = await call('/api/mrbisnb-session-cleaner/action', JSON.parse(big))
    check('超大请求被拒', res.status === 413, `status=${res.status}`)
  }

  // ------------------- 8. 删除/恢复后要顺手让客户端自己的会话列表重读磁盘
  {
    const home = path.join(ROOT, 'sync')
    const id = 'session-abcdefab-0000-4000-8000-000000000008'
    const sessions = path.join(home, 'sessions')
    writeSession(path.join(sessions, 'alpha', id), id, [baseEvent(id), { type: 'user/message', data: { content: [{ type: 'text', text: '删了要立刻消失' }] } }])
    fs.mkdirSync(path.join(home, 'storages'), { recursive: true })
    fs.writeFileSync(path.join(home, 'storages', 'workspace.json'), JSON.stringify({ tables: { workspaces: { w1: { title: 'A', sessionIds: [id] } } }, global: {} }))

    const calls = { list: 0, ids: [] }
    const { call } = await load(home, {
      // 真机（0.3.0-rc.3）里没有写进 inject 的服务只能靠 ctx.get 拿到
      get: (name) => (name === 'sessions' ? {
        refresh: async () => { calls.list += 1 },
        refreshProjections: async (sessionId) => { calls.ids.push(sessionId) },
      } : undefined),
    })

    const trashed = await call('/api/mrbisnb-session-cleaner/action', { action: 'trash', ids: [id] })
    check('删除后触发了客户端列表刷新', trashed.body.sync?.ok === true && calls.list === 1, JSON.stringify(trashed.body.sync))
    check('删除后按 id 重载了投影', calls.ids.includes(id), calls.ids.join(','))

    const restored = await call('/api/mrbisnb-session-cleaner/action', { action: 'restore', ids: [id] })
    check('恢复后再次刷新客户端列表', restored.body.sync?.ok === true && calls.list === 2, JSON.stringify(restored.body.sync))

    // 没有 sessions 服务的旧版本：动作照旧成功，只是 sync 报不可用
    const bare = await load(path.join(ROOT, 'sync-bare'))
    const res = await bare.call('/api/mrbisnb-session-cleaner/action', { action: 'sync', ids: [] })
    check('没有 sessions 服务时不报错，只标记不可用', res.status === 200 && res.body.sync?.ok === false && res.body.sync?.reason === 'no-sessions-service', JSON.stringify(res.body.sync))
  }

  // ------------------- 9. 导出 CSV 不能把会话标题当公式（CSV 注入）
  {
    const home = path.join(ROOT, 'csv')
    const id = 'session-c0ffee11-0000-4000-8000-000000000009'
    writeSession(path.join(home, 'sessions', 'alpha', id), id, [
      { type: 'session', id, version: 4, createdAt: '2026-12-01T10:00:00Z', cwd: 'C:\\work', origin: 'user' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '普通一句' }] } },
      { type: 'session/title', data: { title: '=cmd|\' /c calc\'!A1' } },
    ])
    const { call } = await load(home)
    const exported = await call('/api/mrbisnb-session-cleaner/action', { action: 'export' })
    check('导出成功', exported.body.ok === true, String(exported.body.error))
    const csv = fs.readFileSync(exported.body.path, 'utf8')
    check('公式开头的标题被中和成文本', csv.includes("\"'=cmd") && csv.includes('",=cmd') === false, csv.split('\r\n')[1]?.slice(0, 80))
    check('导出条数正确', exported.body.rows === 1, String(exported.body.rows))
    // 只删自己产出的那个 csv；导出目录是用户的下载目录，绝不能整个删
    fs.rmSync(exported.body.path, { force: true })
  }

  const failed = results.filter((item) => !item.pass)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  if (failed.length > 0) {
    console.log('失败项：')
    for (const item of failed) console.log(` - ${item.name}`)
    process.exitCode = 1
  }
  fs.rmSync(ROOT, { recursive: true, force: true })
}

main().catch((error) => {
  console.error('harness crashed:', error)
  process.exitCode = 1
})