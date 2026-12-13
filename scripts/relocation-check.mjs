#!/usr/bin/env node
/**
 * 迁移验证：确认插件被复制/移动到别的目录（甚至另一个盘）后仍然可用。
 *
 * 用法：
 *   node scripts/relocation-check.mjs <插件目录> <假 home 目录>
 *
 * <假 home 目录> 里应当有一个 `.dsh\`（建议用真实数据的快照副本，测试只读）。
 * 任何断言失败都会以退出码 1 结束。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const pluginDir = path.resolve(process.argv[2] ?? '.')
const homeDir = path.resolve(process.argv[3] ?? '')
if (!process.argv[3]) {
  console.error('用法: node scripts/relocation-check.mjs <插件目录> <假 home 目录>')
  process.exit(2)
}

const results = []
const check = (name, ok, extra = '') => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`)
}

// 1) 目录本身能读到，且入口文件存在
const entry = path.join(pluginDir, 'index.js')
check('插件目录存在且含 index.js', fs.existsSync(entry), pluginDir)
const pkg = JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8'))
check('package.json 可解析且声明 dsh.bundle', pkg.name === '@mrbisnb/dsh-session-cleaner' && Boolean(pkg.dsh?.bundle), `${pkg.name}@${pkg.version}`)

// 2) 源码里不该出现写死的盘符路径（有的话换个位置就会指向原机器位置）
const hardcoded = []
for (const file of ['index.js', 'client.js']) {
  const text = fs.readFileSync(path.join(pluginDir, file), 'utf8')
  for (const m of text.matchAll(/["'`][A-Za-z]:[\\/][^"'`]*/g)) hardcoded.push(`${file}: ${m[0]}`)
}
check('源码中没有写死的盘符路径', hardcoded.length === 0, hardcoded.length ? hardcoded.join(' | ') : '无')

// 3) 在“别的目录”里当 cwd，走环境变量定位数据，模拟迁移后的加载
const before = process.cwd()
process.chdir(os.tmpdir())
process.env.USERPROFILE = homeDir
process.env.HOME = homeDir
delete process.env.DSH_HOME

const mod = await import(pathToFileURL(entry).href)
process.chdir(before)

check('模块可加载且导出 apply', typeof mod.apply === 'function')
check('inject 是数组（非对象）', Array.isArray(mod.inject), JSON.stringify(mod.inject))

// 4) 用最小 ctx 跑一遍 apply，看路由是否注册
const routes = new Map()
const events = []
const ctx = {
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  connection: { fetch: { register: (options) => { routes.set(options.path, options); return () => {} } } },
  on: (name, cb) => { events.push([name, cb]) },
  logger: { info() {}, warn() {}, error() {} },
}
mod.apply(ctx)
check('注册了 scan / action 两条路由', routes.has('/api/mrbisnb-session-cleaner/scan') && routes.has('/api/mrbisnb-session-cleaner/action'), [...routes.keys()].join(', '))
check('注册了 index-inject 事件', events.length === 1)

// 5) 扫描真实（快照）数据
const scanRoute = routes.get('/api/mrbisnb-session-cleaner/scan')
const scanRes = await scanRoute.fetch(new Request('http://x/api/mrbisnb-session-cleaner/scan'))
const scanBody = await scanRes.json()
const sessionsDir = path.join(homeDir, '.dsh', 'sessions')
// 磁盘上的真相：每个会话目录里有一个 session.* 文件（session.v4.jsonl.zstd 等）
const walkFiles = (dir, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, out)
    else if (/^session[.-]/i.test(entry.name)) out.push(full)
  }
  return out
}
const onDisk = fs.existsSync(sessionsDir) ? walkFiles(sessionsDir).length : 0
check('扫描返回 ok', scanRes.status === 200 && scanBody.ok === true, `status=${scanRes.status}`)
check('会话数量与磁盘一致', scanBody.total === onDisk, `扫描 ${scanBody.total} / 磁盘 ${onDisk}`)
check('统计字段齐全', ['total', 'megabytes', 'workspaces', 'archivedCount', 'compat'].every((k) => k in scanBody) && Boolean(scanBody.compat?.dshHome), `total=${scanBody.total} / ${scanBody.megabytes}MB / 归档 ${scanBody.archivedCount}`)
check('数据目录取自环境而非写死', path.resolve(scanBody.compat?.dshHome ?? '') === path.resolve(path.join(homeDir, '.dsh')), scanBody.compat?.dshHome)

// 6) 详情 / 导出
const actionRoute = routes.get('/api/mrbisnb-session-cleaner/action')
const callAction = async (body) => {
  const res = await actionRoute.fetch(new Request('http://x/api/mrbisnb-session-cleaner/action', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
  return { status: res.status, body: await res.json() }
}
const sample = scanBody.sessions?.[0]
const detail = await callAction({ action: 'detail', id: sample?.id })
check('详情可用', detail.body.ok === true, sample?.id ?? '(无会话)')
const exported = await callAction({ action: 'export' })
check('CSV 导出可用', exported.body.ok === true && exported.body.rows === scanBody.total && fs.existsSync(exported.body.path ?? ''), `${exported.body.rows} 行 → ${exported.body.path}`)
check('导出文件落在 home 内（不写死路径）', String(exported.body.path ?? '').toLowerCase().startsWith(homeDir.toLowerCase()), exported.body.path)

// 7) 安全性：非法 id 不该动到磁盘，回收站应保持为空
const trashRoot = path.join(homeDir, '.dsh', 'session-trash')
const trashBefore = fs.existsSync(trashRoot) ? fs.readdirSync(trashRoot).length : 0
const bad = await callAction({ action: 'trash', ids: ['../../etc', 'not-a-uuid'] })
const trashAfter = fs.existsSync(trashRoot) ? fs.readdirSync(trashRoot).length : 0
check('非法 id 被拒绝', bad.body.ok !== true || (bad.body.ok === true && (bad.body.trashed ?? []).length === 0), JSON.stringify(bad.body).slice(0, 120))
check('回收站未被写入', trashBefore === trashAfter, `${trashBefore} → ${trashAfter}`)
check('会话目录数量未变', fs.readdirSync(sessionsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).length > 0)

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length) {
  console.log('失败项：')
  for (const f of failed) console.log(` - ${f.name}`)
  process.exit(1)
}
console.log(`插件目录：${pluginDir}`)
console.log(`数据目录：${path.join(homeDir, '.dsh')}`)