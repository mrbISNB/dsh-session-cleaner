/**
 * 真机端到端：新建一个空会话 → 在侧栏右击它 → 删除会话 → 确认它在不重启的
 * 情况下从侧栏消失 → 清掉回收站里这个测试会话。
 *
 * 只碰自己新建的空会话，不动用户已有数据。
 *
 *   node scripts/ui-test-delete-refresh.mjs
 */

const endpoint = process.env.DSH_CDP ?? 'http://127.0.0.1:9222'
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

const rowKeys = () => `[...document.querySelectorAll('[data-row-key^="session:"]')].map((n) => n.getAttribute('data-row-key').replace(/^session:/u, ''))`

const main = async () => {
  const list = await (await fetch(`${endpoint}/json`)).json()
  const page = list.find((item) => item.type === 'page')
  const socket = await connect(page.webSocketDebuggerUrl)
  await send(socket, 'Runtime.enable')

  const before = await evaluate(socket, `return ${rowKeys()}`)
  console.log('删除前会话数：', before.length)

  const created = await evaluate(socket, `
    const buttons = [...document.querySelectorAll('button, [role="button"], div')]
    const hit = buttons.find((n) => (n.textContent || '').trim().startsWith('新会话') && n.getBoundingClientRect().width > 0)
    if (!hit) return { ok: false, reason: 'no-new-session-button' }
    hit.click()
    await new Promise((r) => setTimeout(r, 3000))
    const now = ${rowKeys()}
    const added = now.filter((id) => !${JSON.stringify(before)}.includes(id))
    return { ok: true, added }
  `)
  console.log('新建会话：', created)
  if (created.ok !== true || created.added.length === 0) {
    console.log('没能造出测试会话，停止')
    socket.close()
    process.exitCode = 1
    return
  }
  const target = created.added[0]

  const deleted = await evaluate(socket, `
    const row = document.querySelector('[data-row-key="session:${target}"]')
    if (!row) return { ok: false, reason: 'row-missing' }
    const box = row.getBoundingClientRect()
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 50, clientY: box.top + 10, button: 2 }))
    await new Promise((r) => setTimeout(r, 700))
    const menu = [...document.querySelectorAll('[role="menu"]')].pop()
    if (!menu) return { ok: false, reason: 'menu-missing' }
    const first = [...menu.querySelectorAll('button')].find((n) => (n.textContent || '').trim() === '删除会话')
    if (!first) return { ok: false, reason: 'entry-missing' }
    first.click()
    await new Promise((r) => setTimeout(r, 300))
    const armed = [...document.querySelectorAll('[role="menu"] button')].find((n) => (n.textContent || '').includes('确认删除'))
    if (!armed) return { ok: false, reason: 'not-armed' }
    armed.click()
    await new Promise((r) => setTimeout(r, 2500))
    return { ok: true, stillListed: ${rowKeys()}.includes('${target}'), count: ${rowKeys()}.length }
  `)
  console.log('右击删除：', deleted)

  const purged = await evaluate(socket, `
    const injected = window.__MRBISNB_SESSION_CLEANER__
    if (!injected) return { ok: false, reason: 'inject-missing' }
    const res = await (await fetch(injected.actionPath, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'purge', ids: ['${target}'], confirm: 'DELETE' }),
    })).json()
    return { ok: res.ok === true, purged: res.purged, failed: res.failed ?? null }
  `)
  console.log('清理回收站里的测试会话：', purged)

  socket.close()
}

main().catch((error) => {
  console.error('test crashed:', error.message)
  process.exitCode = 1
})
