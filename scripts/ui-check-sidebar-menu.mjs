/**
 * 真机验收：工作区侧栏会话右键菜单里的「删除会话」条目。
 *
 * 只验接线，不动数据：把页面里的 fetch 临时换成拦路版本，两次点击后检查
 * 抓到的请求体是不是 trash + 正确的 sessionId，然后把 fetch 换回去。
 *
 *   node scripts/ui-check-sidebar-menu.mjs [--reload]
 */

const endpoint = process.env.DSH_CDP ?? 'http://127.0.0.1:9222'
const wantReload = process.argv.includes('--reload')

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

const evaluate = async (socket, body) => {
  const result = await send(socket, 'Runtime.evaluate', {
    expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true, userGesture: true,
  })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result?.value
}

const main = async () => {
  const list = await (await fetch(`${endpoint}/json`)).json()
  const page = list.find((item) => item.type === 'page')
  const socket = await connect(page.webSocketDebuggerUrl)
  await send(socket, 'Runtime.enable')
  await send(socket, 'Page.enable')
  if (wantReload) {
    await send(socket, 'Page.reload', { ignoreCache: true })
    await sleep(6500)
  }

  const opened = await evaluate(socket, `
    const row = document.querySelector('[data-row-key^="session:"]')
    if (!row) return { ok: false, reason: 'sidebar-row-missing' }
    const box = row.getBoundingClientRect()
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 40, clientY: box.top + 10, button: 2 }))
    await new Promise((r) => setTimeout(r, 700))
    const sessionId = row.getAttribute('data-row-key').replace(/^session:/u, '')
    const menus = [...document.querySelectorAll('[role="menu"]')]
    const menu = menus[menus.length - 1]
    if (!menu) return { ok: false, reason: 'menu-not-open' }
    const labels = [...menu.querySelectorAll('[role="menuitem"]')].map((n) => (n.innerText || '').replace(/\\n/gu, ' ').trim())
    const entry = [...menu.querySelectorAll('button')].find((n) => (n.textContent || '').trim() === '删除会话')
    return { ok: true, sessionId, labels, hasEntry: entry !== undefined, role: entry?.getAttribute('role') ?? null }
  `)
  console.log('菜单：', opened)

  const flow = await evaluate(socket, `
    const realFetch = window.fetch
    const captured = []
    window.fetch = (input, init) => {
      try {
        const url = typeof input === 'string' ? input : input?.url
        if (typeof init?.body === 'string' && url && url.includes('mrbisnb-session-cleaner')) captured.push({ url, body: JSON.parse(init.body) })
      } catch { /* not our call */ }
      return Promise.resolve(new Response(JSON.stringify({ ok: true, moved: 1 }), { status: 200, headers: { 'content-type': 'application/json' } }))
    }
    const menus = [...document.querySelectorAll('[role="menu"]')]
    const menu = menus[menus.length - 1]
    if (!menu) return { ok: false, reason: 'menu-closed-too-early' }
    const entry = [...menu.querySelectorAll('button')].find((n) => (n.textContent || '').trim() === '删除会话')
    if (!entry) return { ok: false, reason: 'entry-missing' }
    const first = entry.textContent.trim()
    entry.click()
    await new Promise((r) => setTimeout(r, 350))
    const armedLabel = [...document.querySelectorAll('[role="menu"] button')].map((n) => (n.textContent || '').trim()).find((t) => t.includes('确认删除')) ?? null
    const armedEntry = [...document.querySelectorAll('[role="menu"] button')].find((n) => (n.textContent || '').includes('确认删除'))
    if (armedEntry) armedEntry.click()
    await new Promise((r) => setTimeout(r, 600))
    window.fetch = realFetch
    return { ok: true, first, armedLabel, captured, menuClosed: [...document.querySelectorAll('[role="menu"]')].length === 0 }
  `)
  console.log('点击流程：', flow)

  socket.close()
}

main().catch((error) => {
  console.error('check crashed:', error.message)
  process.exitCode = 1
})
