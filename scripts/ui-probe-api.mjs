/**
 * 在客户端页面里直接打插件自己的接口，看宿主端（会话列表同步）是不是活的。
 *
 *   node scripts/ui-probe-api.mjs
 */

const endpoint = process.env.DSH_CDP ?? 'http://127.0.0.1:9222'

const targets = async () => (await fetch(`${endpoint}/json`)).json()

const connect = (url) => new Promise((resolve, reject) => {
  const socket = new WebSocket(url)
  socket.addEventListener('open', () => resolve(socket), { once: true })
  socket.addEventListener('error', () => reject(new Error('CDP 连接失败')), { once: true })
})

let messageId = 0
const send = (socket, method, params = {}) => {
  const id = (messageId += 1)
  return new Promise((resolve, reject) => {
    const onMessage = (event) => {
      const payload = JSON.parse(event.data)
      if (payload.id !== id) return
      socket.removeEventListener('message', onMessage)
      if (payload.error) reject(new Error(payload.error.message))
      else resolve(payload.result)
    }
    socket.addEventListener('message', onMessage)
    socket.send(JSON.stringify({ id, method, params }))
  })
}

const evaluate = async (socket, expression) => {
  const result = await send(socket, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? '执行报错')
  return result.result?.value
}

const main = async () => {
  const list = await targets()
  const page = list.find((item) => item.type === 'page')
  const socket = await connect(page.webSocketDebuggerUrl)
  await send(socket, 'Runtime.enable')

  const out = await evaluate(socket, `(async () => {
    const injected = window.__MRBISNB_SESSION_CLEANER__
    if (!injected) return { step: 'inject', ok: false }
    const scan = await (await fetch(injected.routePath)).json()
    const sync = await (await fetch(injected.actionPath, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'sync', ids: [] }),
    })).json()
    return {
      step: 'done',
      scanOk: scan.ok === true,
      sessions: scan.sessions?.length ?? 0,
      syncOk: sync.ok === true,
      syncBody: sync.sync ?? null,
    }
  })()`)
  console.log(out)
  socket.close()
}

main().catch((error) => {
  console.error('probe crashed:', error.message)
  process.exitCode = 1
})
