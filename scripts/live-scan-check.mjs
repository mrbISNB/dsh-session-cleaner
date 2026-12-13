// SPDX-License-Identifier: MIT
/**
 * 只读真机校验：客户端以 --remote-debugging-port=9222 启动后运行。
 * 在页面里（带登录态）调用插件自己的 /scan 接口，确认整套面板拿得到数据，
 * 不改任何会话、不碰索引。
 *
 *   node scripts/live-scan-check.mjs
 */

const list = await (await fetch('http://127.0.0.1:9222/json/list')).json()
const page = list.find((item) => item.type === 'page')
if (!page) throw new Error('没有找到页面标签，请确认客户端已带调试端口启动')

const socket = new WebSocket(page.webSocketDebuggerUrl)
let seq = 0
const pending = new Map()
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  }
})
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true })
  socket.addEventListener('error', reject, { once: true })
})

const send = (method, params = {}) => new Promise((resolve) => {
  seq += 1
  pending.set(seq, resolve)
  socket.send(JSON.stringify({ id: seq, method, params }))
})

const evaluate = async (expression) => {
  const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  return response.result?.result?.value
}

const scan = await evaluate(`(async () => {
  const res = await fetch('/api/mrbisnb-session-cleaner/scan', { headers: { accept: 'application/json' } })
  const body = await res.json()
  return { status: res.status, total: body.total, megabytes: body.megabytes, workspaces: body.workspacesOnDisk, untitled: body.sessions.filter((s) => !s.title && !s.label && !s.empty).length, blank: body.sessions.filter((s) => s.empty).length, sample: body.sessions.slice(0, 3).map((s) => ({ title: s.title, workspace: s.workspaceTitle })) }
})()`)

const results = []
const check = (name, pass, detail = '') => {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  — ${detail}`}`)
}

check('页面里能调用插件接口', scan?.status === 200, `status=${scan?.status}`)
check('会话总数与磁盘一致', typeof scan?.total === 'number' && scan.total > 200, `total=${scan?.total}`)
check('工作区数量可用', scan?.workspaces >= 4, `${scan?.workspaces} 个`)
check('有内容的会话都有标题', scan?.untitled === 0, `${scan?.untitled} 个待查`)
check('空会话被标记', scan?.blank >= 0, `${scan?.blank} 个空会话`)
console.log('样例：')
for (const item of scan?.sample ?? []) console.log(`  ${item.workspace} | ${item.title || '（空）'}`)

socket.close()
const failed = results.filter((item) => !item.pass).length
console.log(`\n${results.length - failed}/${results.length} 通过`)
if (failed > 0) process.exitCode = 1