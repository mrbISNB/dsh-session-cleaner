/**
 * 在客户端页面里跑一段 JS 并把结果打回来（调试 / 真机验证用）。
 *
 *   node scripts/cdp-eval.mjs "document.title"
 *   node scripts/cdp-eval.mjs --reload "文档表达式"
 *
 * 表达式支持 async（会被 await）。返回 JSON 打印。
 */

const endpoint = process.env.DSH_CDP ?? 'http://127.0.0.1:9222'
const args = process.argv.slice(2)
const wantReload = args.includes('--reload')
const expression = args.filter((item) => item !== '--reload').join(' ')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

const main = async () => {
  const list = await (await fetch(`${endpoint}/json`)).json()
  const page = list.find((item) => item.type === 'page')
  const socket = await connect(page.webSocketDebuggerUrl)
  await send(socket, 'Runtime.enable')
  await send(socket, 'Page.enable')
  if (wantReload) {
    await send(socket, 'Page.reload', { ignoreCache: true })
    await sleep(6000)
  }
  const result = await send(socket, 'Runtime.evaluate', {
    expression: `(async () => { ${expression} })()`,
    awaitPromise: true, returnByValue: true, userGesture: true,
  })
  if (result.exceptionDetails) {
    console.error('执行报错：', result.exceptionDetails.text, result.exceptionDetails.exception?.description ?? '')
    process.exitCode = 1
  } else {
    console.log(JSON.stringify(result.result?.value, null, 2))
  }
  socket.close()
}

main().catch((error) => {
  console.error('cdp crashed:', error.message)
  process.exitCode = 1
})
