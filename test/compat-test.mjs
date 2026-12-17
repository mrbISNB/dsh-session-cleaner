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
function writeSession(dir, { id, title, format, version = 4, archived = false, origin = 'user', cwd = 'C:\\work\\demo' }) {
  fs.mkdirSync(dir, { recursive: true })
  const events = [
    { type: 'session', id, version, createdAt: new Date('2026-12-01T10:00:00Z').toISOString(), isSeeded: false, delegationDepth: 0, cwd, origin },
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

    const scan = await call(routes, '/api/mrbisnb-session-cleaner/scan')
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
    const trash = await call(routes, '/api/mrbisnb-session-cleaner/action', { method: 'POST', body: { action: 'trash', ids: [IDS.v3] } })
    check(`[${shape}] 删除进入回收站`, trash.ok === true && trash.moved === 1, JSON.stringify(trash.failed))
    const afterDelete = JSON.parse(fs.readFileSync(path.join(home, 'storages', 'workspace.json'), 'utf8'))
    const shapeKept = JSON.stringify(Object.keys(afterDelete).sort()) === JSON.stringify(Object.keys(before).sort())
    check(`[${shape}] 删除后索引结构不变`, shapeKept, Object.keys(afterDelete).join(','))

    const stillThere = await call(routes, '/api/mrbisnb-session-cleaner/scan')
    check(`[${shape}] 删除后剩 4 个`, stillThere.total === 4, `total=${stillThere.total}`)
    const noDangling = JSON.stringify(afterDelete).includes(IDS.v3) === false
    check(`[${shape}] 索引里无残留引用`, noDangling)

    const restore = await call(routes, '/api/mrbisnb-session-cleaner/action', { method: 'POST', body: { action: 'restore', ids: [IDS.v3] } })
    check(`[${shape}] 恢复成功`, restore.ok === true && restore.restored === 1, JSON.stringify(restore.failed))
    const afterRestore = await call(routes, '/api/mrbisnb-session-cleaner/scan')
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
    const scan = await call(routes, '/api/mrbisnb-session-cleaner/scan')
    check('旧版本下扫描可用', scan.ok === true && scan.total === 5, `total=${scan.total}`)
    const trash = await call(routes, '/api/mrbisnb-session-cleaner/action', { method: 'POST', body: { action: 'trash', ids: [IDS.v4] } })
    check('旧版本下删除可用', trash.ok === true, JSON.stringify(trash.failed))
    const purge = await call(routes, '/api/mrbisnb-session-cleaner/action', { method: 'POST', body: { action: 'purge', ids: [IDS.v4], confirm: 'DELETE' } })
    check('旧版本下永久删除可用', purge.ok === true && purge.purged === 1)
  }

  // a home with no workspace index at all must still list everything
  {
    const home = path.join(ROOT, 'home-noindex')
    const sessions = path.join(home, 'sessions')
    writeSession(path.join(sessions, 'only-workspace', IDS.v4), { id: IDS.v4, title: '无索引场景', format: 'zstd' })
    const { routes } = await withHome(home)
    const scan = await call(routes, '/api/mrbisnb-session-cleaner/scan')
    check('没有索引文件也能列出会话', scan.ok === true && scan.total === 1, `total=${scan.total} shape=${scan.compat.indexShape}`)
    check('没有索引时工作区名退回目录名', scan.sessions[0].workspaceTitle === 'only-workspace', `"${scan.sessions[0].workspaceTitle}"`)
  }

  // DSH 0.3.0-rc.1: cwd-derived project folders, _no-cwd, session format v4 and
  // the new `side` / `rewind` origins, against a v2 index carrying 0.3 keys
  {
    const home = path.join(ROOT, 'home-dsh030')
    const sessions = path.join(home, 'sessions')
    const ID30 = {
      side: 'session-66666666-6666-4666-8666-666666666666',
      rewind: 'session-77777777-7777-4777-8777-777777777777',
      sub: 'session-88888888-8888-4888-8888-888888888888',
      nocwd: 'session-99999999-9999-4999-8999-999999999999',
      loose: 'session-aaaaaaaa-1111-4111-8111-111111111111',
      fork: 'session-bbbbbbbb-1111-4111-8111-111111111111',
    }
    const project = '--E-dsh-work-alpha--'
    writeSession(path.join(sessions, project, ID30.side), { id: ID30.side, title: '侧栏里问的补充', format: 'zstd', origin: 'side' })
    writeSession(path.join(sessions, project, ID30.rewind), { id: ID30.rewind, title: '被回退掉的那支', format: 'zstd', origin: 'rewind' })
    writeSession(path.join(sessions, project, ID30.fork), { id: ID30.fork, title: '从这条分叉出去的', format: 'zstd', origin: 'fork' })
    writeSession(path.join(sessions, project, ID30.sub), { id: ID30.sub, title: '子代理跑的一轮', format: 'zstd', origin: 'subagent' })
    writeSession(path.join(sessions, '_no-cwd', ID30.nocwd), { id: ID30.nocwd, title: '没有 cwd 的会话', format: 'zstd', cwd: undefined })
    writeSession(path.join(sessions, '--D-data-loose--', ID30.loose), { id: ID30.loose, title: '索引里没登记的会话', format: 'zstd' })

    fs.mkdirSync(path.join(home, 'storages'), { recursive: true })
    const index30 = path.join(home, 'storages', 'workspace.json')
    const ws30 = 'cccccccc-0000-4000-8000-000000000003'
    fs.writeFileSync(index30, JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: {
        initialized: true,
        defaultWorkspaceId: ws30,
        workspaceIds: [ws30],
        archivedSessionIds: [ID30.rewind],
        pinnedSessionIds: [ID30.side],
        pendingMutation: null,
      },
      tables: { workspaces: {
        [ws30]: { path: 'E:\\dsh\\work\\alpha', title: 'Alpha 工作区', sessionIds: [ID30.side, ID30.rewind, ID30.sub], createdAt: 1, updatedAt: 2 },
      } },
    }, null, 2))

    const { routes } = await withHome(home)
    const scan = await call(routes, '/api/mrbisnb-session-cleaner/scan')
    check('[0.3] 六个会话全部扫到', scan.total === 6, `total=${scan.total}`)
    check('[0.3] 索引形态仍是 v2', scan.compat.indexShape === 'v2', scan.compat.indexShape)

    const byId = Object.fromEntries(scan.sessions.map((item) => [item.id, item]))
    check('[0.3] side 归为侧栏对话', byId[ID30.side]?.kind === '侧栏对话', byId[ID30.side]?.kind)
    check('[0.3] rewind 归为回退', byId[ID30.rewind]?.kind === '回退', byId[ID30.rewind]?.kind)
    check('[0.3] fork 归为分叉（0.3.0-rc.2 新增）', byId[ID30.fork]?.kind === '分叉', byId[ID30.fork]?.kind)
    check('[0.3] subagent 仍归为子会话', byId[ID30.sub]?.kind === '子会话', byId[ID30.sub]?.kind)
    check('[0.3] _no-cwd 目录也被扫到', byId[ID30.nocwd]?.title === '没有 cwd 的会话', byId[ID30.nocwd]?.title)
    check('[0.3] _no-cwd 会话可定位', (await call(routes, '/api/mrbisnb-session-cleaner/action', { method: 'POST', body: { action: 'detail', id: ID30.nocwd } })).ok === true)

    check('[0.3] --cwd-- 目录名转成路径', /^D:.+loose$/u.test(byId[ID30.loose]?.workspaceTitle ?? ''), byId[ID30.loose]?.workspaceTitle)
    check('[0.3] 索引里的工作区名优先', byId[ID30.side]?.workspaceTitle === 'Alpha 工作区', byId[ID30.side]?.workspaceTitle)
    check('[0.3] v4 文件名被识别', byId[ID30.side]?.format === 'session.v4.jsonl.zstd', byId[ID30.side]?.format)
    check('[0.3] 置顶只是标记不影响归档', byId[ID30.rewind]?.archived === true && byId[ID30.side]?.archived === false)

    const detail = await call(routes, '/api/mrbisnb-session-cleaner/action', { method: 'POST', body: { action: 'detail', id: ID30.side } })
    check('[0.3] 详情读到 origin=side', detail.ok === true && detail.origin === 'side', String(detail.origin))

    const trash = await call(routes, '/api/mrbisnb-session-cleaner/action', { method: 'POST', body: { action: 'trash', ids: [ID30.sub] } })
    check('[0.3] 删除进入回收站', trash.ok === true && trash.moved === 1, JSON.stringify(trash.failed))
    const after = JSON.parse(fs.readFileSync(index30, 'utf8'))
    check('[0.3] 删除后保留 initialized/defaultWorkspaceId/workspaceIds',
      after.global?.initialized === true && after.global?.defaultWorkspaceId === ws30 && Array.isArray(after.global?.workspaceIds),
      JSON.stringify(after.global))
    check('[0.3] 删除后保留 pendingMutation 与 unit 段',
      Object.prototype.hasOwnProperty.call(after.global ?? {}, 'pendingMutation') && after.unit?.version === 2)
    check('[0.3] 索引里无残留引用', JSON.stringify(after).includes(ID30.sub) === false)

    const restore = await call(routes, '/api/mrbisnb-session-cleaner/action', { method: 'POST', body: { action: 'restore', ids: [ID30.sub] } })
    check('[0.3] 恢复成功', restore.ok === true && restore.restored === 1, JSON.stringify(restore.failed))
    const back = await call(routes, '/api/mrbisnb-session-cleaner/scan')
    check('[0.3] 恢复后仍是 6 个且类型正确', back.total === 6 && back.sessions.find((item) => item.id === ID30.sub)?.kind === '子会话', `total=${back.total}`)
  }

  // condensed transcript preview: roles, clipping, and long sessions reporting a cut
  {
    const home = path.join(ROOT, 'home-preview')
    const sessions = path.join(home, 'sessions', 'preview-workspace')
    const ID = {
      short: 'session-12121212-1212-4121-8121-121212121212',
      long: 'session-13131313-1313-4131-8131-131313131313',
      noisy: 'session-14141414-1414-4141-8141-141414141414',
      injected: 'session-15151515-1515-4151-8151-151515151515',
      collapse: 'session-16161616-1616-4161-8161-161616161616',
      code: 'session-17171717-1717-4171-8171-171717171717',
    }
    writeSession(path.join(sessions, ID.short), { id: ID.short, title: '短会话', format: 'zstd' })

    // 30 exchanges: the preview must stop at its own limit and say it was cut
    fs.mkdirSync(path.join(sessions, ID.long), { recursive: true })
    const longEvents = [{ type: 'session', id: ID.long, version: 4, createdAt: '2026-12-01T10:00:00Z', cwd: 'C:\\work\\demo', origin: 'user' }]
    for (let i = 1; i <= 30; i += 1) {
      longEvents.push({ type: 'user/message', data: { content: [{ type: 'text', text: `第 ${i} 个问题` }] } })
      longEvents.push({ type: 'assistant/message', data: { model: 'qwen3.8-flash', content: [{ type: 'text', text: `第 ${i} 个回答` }] } })
    }
    fs.writeFileSync(path.join(sessions, ID.long, 'session.v4.jsonl'),
      `${longEvents.map((event) => JSON.stringify(event)).join('\n')}\n`)

    // reasoning, token counters and state snapshots must not reach the preview
    fs.mkdirSync(path.join(sessions, ID.noisy), { recursive: true })
    const noisyEvents = [
      { type: 'session', id: ID.noisy, version: 4, createdAt: '2026-12-01T10:00:00Z', cwd: 'C:\\work\\demo', origin: 'user' },
      { type: 'session/reasoning', data: { text: '这段思考不该出现在预览里' } },
      { type: 'user/message', data: { content: [{ type: 'text', text: '看看磁盘' }] } },
      { type: 'tool/call', data: { toolName: 'shell', input: { command: 'dir C:\\' } } },
      { type: 'assistant/message', data: { content: [{ type: 'text', text: '磁盘还剩 12 GB。' }, { type: 'reasoning', text: '被过滤掉的思考' }] } },
      { type: 'usage/update', data: { tokens: 42 } },
    ]
    fs.writeFileSync(path.join(sessions, ID.noisy, 'session.v4.jsonl'),
      `${noisyEvents.map((event) => JSON.stringify(event)).join('\n')}\n`)

    const { routes } = await withHome(home)
    const detail = (id) => call(routes, '/api/mrbisnb-session-cleaner/action', { method: 'POST', body: { action: 'detail', id } })

    const short = await detail(ID.short)
    check('[预览] 短会话只有两条：用户 / 助手',
      short.preview?.entries?.map((entry) => entry.role).join(',') === 'user,assistant',
      JSON.stringify(short.preview?.entries?.map((entry) => entry.role)))
    check('[预览] 未被截断', short.preview?.truncated === false, String(short.preview?.truncated))
    check('[预览] 工具调用不占行', short.preview?.entries?.length === 2, 'len=' + short.preview?.entries?.length)

    const long = await detail(ID.long)
    check('[预览] 长会话截到上限', long.preview?.entries?.length === long.preview?.limit && long.preview.limit === 24, `len=${long.preview?.entries?.length} limit=${long.preview?.limit}`)
    check('[预览] 长会话标记为已截断', long.preview?.truncated === true)
    check('[预览] 截断后仍是对话顺序', long.preview?.entries?.[0]?.text === '第 1 个问题' && long.preview?.entries?.[1]?.text === '第 1 个回答',
      `${long.preview?.entries?.[0]?.text} / ${long.preview?.entries?.[1]?.text}`)

    // 注入的脚手架（system-reminder 块）不该成为预览的第一条
    const noisy = await detail(ID.noisy)
    const noisyText = JSON.stringify(noisy.preview?.entries ?? [])
    check('[预览] 思考与用量事件被过滤', noisyText.includes('思考') === false && noisyText.includes('42') === false, noisyText)
    check('[预览] 工具调用不进预览，只留对话两行', noisy.preview?.entries?.length === 2, `len=${noisy.preview?.entries?.length}`)

    fs.mkdirSync(path.join(sessions, ID.injected), { recursive: true })
    const injectedEvents = [
      { type: 'session', id: ID.injected, version: 4, createdAt: '2026-12-01T10:00:00Z', cwd: 'C:\\work\\demo', origin: 'user' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '<system-reminder>\n<current-date>2026-12-14</current-date>\n</system-reminder>\n帮我清理 E 盘的旧会话' }] } },
      { type: 'user/message', data: { content: [{ type: 'text', text: '<system-reminder>\n只有脚手架\n</system-reminder>' }] } },
      { type: 'user/message', data: { content: [{ type: 'text', text: 'Time sampled while preparing turn 1, step 1: 2026-12-12T02:33:07+08:00' }] } },
      { type: 'user/message', data: { content: [{ type: 'text', text: 'If the user names a skill, or the task clearly matches a skill\u2019s description' }] } },
      { type: 'assistant/message', data: { content: [{ type: 'text', text: '好的，先扫一遍磁盘。' }] } },
    ]
    fs.writeFileSync(path.join(sessions, ID.injected, 'session.v4.jsonl'),
      `${injectedEvents.map((event) => JSON.stringify(event)).join('\n')}\n`)
    const injected = await detail(ID.injected)
    check('[预览] 注入块被剥掉，只留用户原话',
      injected.preview?.entries?.[0]?.text === '帮我清理 E 盘的旧会话',
      String(injected.preview?.entries?.[0]?.text))
    check('[预览] 纯脚手架的消息整条跳过', injected.preview?.entries?.length === 2, `len=${injected.preview?.entries?.length}`)

    // 连着 5 次工具调用必须收成 2 行 + 一行汇总，好让助手回复留在视野里
    fs.mkdirSync(path.join(sessions, ID.collapse), { recursive: true })
    const collapseEvents = [
      { type: 'session', id: ID.collapse, version: 4, createdAt: '2026-12-01T10:00:00Z', cwd: 'C:\\work\\demo', origin: 'user' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '把日志翻一遍' }] } },
    ]
    for (let i = 1; i <= 5; i += 1) {
      collapseEvents.push({ type: 'tool/call', data: { toolName: 'read', input: { path: `log-${i}.txt` } } })
    }
    collapseEvents.push({ type: 'assistant/message', data: { content: [{ type: 'text', text: '日志里只有一次超时。' }] } })
    fs.writeFileSync(path.join(sessions, ID.collapse, 'session.v4.jsonl'),
      `${collapseEvents.map((event) => JSON.stringify(event)).join('\n')}\n`)
    const collapsed = await detail(ID.collapse)
    const roles = collapsed.preview?.entries?.map((entry) => entry.role).join(',')
    check('[预览] 连续工具调用一行都不占', roles === 'user,assistant', roles)
    check('[预览] 也不再出现「另有 N 次工具调用」',
      JSON.stringify(collapsed.preview?.entries ?? []).includes('工具调用') === false, JSON.stringify(collapsed.preview?.entries ?? []))

    // 代码不进预览：源码变占位符，块里的报错留下；工具参数只留路径，不留命令
    fs.mkdirSync(path.join(sessions, ID.code), { recursive: true })
    const codeEvents = [
      { type: 'session', id: ID.code, version: 4, createdAt: '2026-12-01T10:00:00Z', cwd: 'C:\\work\\demo', origin: 'user' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '这段帮我看看' }] } },
      { type: 'assistant/message', data: { content: [{ type: 'text', text: '写法是这样：\n```js\nconst cache = new Map()\nfor (const row of rows) cache.set(row.id, row)\n```\n或者用 `Map` 就够了。' }] } },
      { type: 'assistant/message', data: { content: [{ type: 'text', text: '跑起来就报这个：\n```\nError: connect ECONNREFUSED 127.0.0.1:9222\n    at TCPConnectWrap.afterConnect\n```' }] } },
      { type: 'tool/call', data: { toolName: 'pwsh', input: { command: 'pnpm test --reporter=dot' } } },
      { type: 'tool/call', data: { toolName: 'read', input: { path: 'E:\\doubao\\dsh-session-cleaner\\index.js' } } },
      { type: 'tool/result', data: { toolName: 'pwsh', output: 'build ok\nerror: 找不到该会话目录\n  at scan (index.js:1)' } },
      { type: 'tool/result', data: { toolName: 'pwsh', output: '87/87 通过' } },
    ]
    fs.writeFileSync(path.join(sessions, ID.code, 'session.v4.jsonl'),
      `${codeEvents.map((event) => JSON.stringify(event)).join('\n')}\n`)
    const coded = await detail(ID.code)
    const codeEntries = coded.preview?.entries ?? []
    const codeText = JSON.stringify(codeEntries)
    const codeReply = codeEntries[1]?.text ?? ''
    check('[预览] 代码块变占位符', codeReply.includes('（代码已省略）'), codeReply)
    check('[预览] 源码内容不出现',
      codeText.includes('const cache') === false && codeText.includes('cache.set') === false, codeText)
    check('[预览] 行内代码去掉反引号', codeReply.includes('`') === false && codeReply.includes('Map'), codeReply)
    const errReply = codeEntries[2]?.text ?? ''
    check('[预览] 代码块里的报错被留下', errReply.includes('ECONNREFUSED'), errReply)
    check('[预览] 报错不带源码缩进', errReply.includes('TCPConnectWrap') === false, errReply)
    check('[预览] 工具调用内容不出现',
      codeText.includes('pnpm test') === false && codeText.includes('index.js"') === false, codeText)
    check('[预览] 只留报错那一行',
      codeEntries.length === 4 && codeEntries[3]?.text === 'pwsh 报错：error: 找不到该会话目录',
      `${codeEntries.length} / ${codeEntries[3]?.text}`)
    check('[预览] 无报错的工具结果不出现', codeText.includes('87/87') === false, codeText)
  }

  // ------------------------------------------------- 客户端：右击菜单与会话删除
  {
    const client = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
    check('[客户端] 按包名注册模块', client.includes("id: '@mrbisnb/dsh-session-cleaner'"))
    check('[客户端] 会话行挂了右击菜单', client.includes('onContextMenu: (event) => openMenu(event, item)'))
    check('[客户端] 右击菜单里有删除会话', client.includes("menuDelete: '删除会话'") && client.includes('menuItem(zh.menuDelete'))
    check('[客户端] 右击删除走回收站确认流程', /menuDelete[\s\S]{0,80}askDelete\(\[menu\.item\]\)/u.test(client))
    check('[客户端] 菜单固定定位不会被列表裁掉', /position: 'fixed', left: menu\.x, top: menu\.y/u.test(client))
    // 工作区会话（客户端自带侧栏）右键菜单里的删除条目
    check('[客户端] 注册了会话右键菜单插槽',
      client.includes("'sidebar.workspaces.session.menu.item'") && /ctx\.slots\.inject\(name, \(\) => ctx\.slots\.register/u.test(client))
    check('[客户端] 右键条目用 sessionId 而不是猜 DOM',
      client.includes('props?.sessionId') && client.includes('props?.useMenuOpenState'))
    check('[客户端] 右键删除是两段式确认，删完收起菜单',
      client.includes("armed ? '确认删除？再点一次'") && /closeMenu !== null\) closeMenu\(false\)/u.test(client))
    check('[客户端] 右键条目带 menuitem 语义', client.includes("role: 'menuitem'"))
    check('[客户端] 右键删除同样走回收站动作', /action: 'trash', ids: \[id\]/u.test(client))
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
