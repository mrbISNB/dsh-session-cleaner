/**
 * 通过 Electron 的 DevTools 端口（默认 9222）看一眼插件面板的真实 DOM：
 * 面板在不在、会话行有没有右击菜单。
 *
 *   node scripts/ui-probe.mjs            # 只看现状
 *   node scripts/ui-probe.mjs --reload   # 先重载页面（让新 client.js 生效）再看
 */

const endpoint = process.env.DSH_CDP ?? 'http://127.0.0.1:9222'
const wantReload = process.argv.includes('--reload')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function targets() {
  const res = await fetch(`${endpoint}/json`)
  return res.json()
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    socket.addEventListener('open', () => resolve(socket), { once: true })
    socket.addEventListener('error', (event) => reject(new Error(`CDP 连接失败：${event?.message ?? 'unknown'}`)), { once: true })
  })
}

let messageId = 0
function send(socket, method, params = {}) {
  const id = (messageId += 1)
  return new Promise((resolve, reject) => {
    const onMessage = (event) => {
      let payload = null
      try { payload = JSON.parse(event.data) } catch { return }
      if (payload.id !== id) return
      socket.removeEventListener('message', onMessage)
      if (payload.error) reject(new Error(`${method} 失败：${payload.error.message}`))
      else resolve(payload.result)
    }
    socket.addEventListener('message', onMessage)
    socket.send(JSON.stringify({ id, method, params }))
  })
}

async function evaluate(socket, expression) {
  const result = await send(socket, 'Runtime.evaluate', {
    expression, awaitPromise: true, returnByValue: true, userGesture: true,
  })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? '页面里执行报错')
  return result.result?.value
}

const main = async () => {
  const list = await targets()
  const page = list.find((item) => item.type === 'page' && /dsh|4201|localhost|127\.0\.0\.1/u.test(item.url ?? ''))
    ?? list.find((item) => item.type === 'page')
  if (!page) {
    console.log('没找到可调试的页面，请在客户端里打开一次窗口')
    process.exitCode = 1
    return
  }
  console.log(`页面：${page.title} — ${page.url}`)

  const socket = await connect(page.webSocketDebuggerUrl)
  await send(socket, 'Runtime.enable')

  if (wantReload) {
    console.log('重载页面 …')
    await send(socket, 'Page.enable')
    await send(socket, 'Page.reload', { ignoreCache: true })
    await sleep(6000)
  }

  const probe = `(() => {
    const root = document.querySelector('[data-mrbisnb-session-cleaner]')
    const mount = window.__MRBISNB_SESSION_CLEANER__ ? 'inject-ok' : 'inject-missing'
    const icon = [...document.querySelectorAll('*')].some((node) => node.childElementCount === 0 && (node.textContent || '').trim() === '🧹')
    return { mount, panel: root !== null, icon, href: location.href }
  })()`
  console.log('环境：', await evaluate(socket, probe))

  // 面板没开就先点一下侧栏的扫把图标
  const opened = await evaluate(socket, `(() => {
    if (document.querySelector('[data-mrbisnb-session-cleaner]') !== null) return 'already-open'
    const hit = [...document.querySelectorAll('*')].find((node) => node.childElementCount === 0 && (node.textContent || '').trim() === '🧹')
    if (!hit) return 'no-icon'
    hit.click()
    return 'clicked'
  })()`)
  console.log('打开面板：', opened)
  await sleep(2500)

  const rows = await evaluate(socket, `(() => {
    const root = document.querySelector('[data-mrbisnb-session-cleaner]')
    if (root === null) return { panel: false }
    const text = root.innerText || ''
    return { panel: true, rows: text.split('\\n').filter((line) => line.trim() !== '').length, head: text.slice(0, 160) }
  })()`)
  console.log('面板内容：', rows)

  const menu = await evaluate(socket, `(() => {
    const root = document.querySelector('[data-mrbisnb-session-cleaner]')
    if (root === null) return { ok: false, reason: 'panel-missing' }
    const scroll = [...root.querySelectorAll('div')].find((node) => node.style.overflow === 'auto' || node.style.overflowY === 'auto')
    const host = scroll ?? root
    const row = [...host.children].find((node) => node.querySelector && node.querySelector('input[type="checkbox"]') !== null && node.style && node.style.cursor === 'pointer')
    if (!row) return { ok: false, reason: 'no-row', children: [...host.children].slice(0, 3).map((node) => (node.textContent || '').slice(0, 20)) }
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 320, clientY: 260, button: 2 }))
    return { ok: true, rowText: (row.innerText || '').split('\\n')[0] }
  })()`)
  console.log('触发右击：', menu)
  await sleep(600)

  const after = await evaluate(socket, `(() => {
    const nodes = [...document.querySelectorAll('div')].filter((node) => node.style && node.style.position === 'fixed' && node.style.zIndex === '9999')
    if (nodes.length === 0) return { menu: false }
    const items = [...nodes[0].querySelectorAll('button')].map((button) => (button.textContent || '').trim())
    return { menu: true, items, hasDelete: items.some((label) => label === '删除会话') }
  })()`)
  console.log('右击菜单：', after)

  // 点「删除会话」只应弹出确认弹窗，确认前不能动磁盘
  const confirmFlow = await evaluate(socket, `(() => {
    const menu = [...document.querySelectorAll('div')].find((node) => node.style && node.style.position === 'fixed' && node.style.zIndex === '9999')
    if (!menu) return { ok: false, reason: 'menu-missing' }
    const del = [...menu.querySelectorAll('button')].find((button) => (button.textContent || '').trim() === '删除会话')
    if (!del) return { ok: false, reason: 'delete-missing' }
    del.click()
    return { ok: true, clicked: true }
  })()`)
  console.log('点删除会话：', confirmFlow)
  await sleep(800)

  const sheet = await evaluate(socket, `(() => {
    const text = document.body.innerText || ''
    const shown = /确认删除/u.test(text)
    const menuGone = [...document.querySelectorAll('div')].every((node) => !(node.style && node.style.position === 'fixed' && node.style.zIndex === '9999'))
    const cancel = [...document.querySelectorAll('button')].find((button) => (button.textContent || '').trim() === '取消')
    if (cancel) cancel.click()
    return { confirmShown: shown, menuClosed: menuGone, cancelled: cancel !== undefined }
  })()`)
  console.log('确认弹窗：', sheet)

  socket.close()
}

main().catch((error) => {
  console.error('probe crashed:', error.message)
  process.exitCode = 1
})
