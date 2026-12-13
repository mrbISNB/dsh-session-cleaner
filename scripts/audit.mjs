#!/usr/bin/env node
/**
 * 只读体检：把插件依赖的磁盘事实逐条核对一遍，找出真实数据里的异常。
 *
 *   node scripts/audit.mjs [home 目录]
 *
 * 默认体检当前用户的 ~/.dsh；给一个目录就当它是 USERPROFILE，读 <home>/.dsh。
 * 全程只读：不写缓存、不动索引、不碰回收站。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const homeArg = process.argv[2]
const HOME = homeArg ? path.resolve(homeArg) : os.homedir()
process.env.USERPROFILE = HOME
process.env.HOME = HOME
delete process.env.DSH_HOME

const DSH_HOME = path.join(HOME, '.dsh')
const SESSIONS = path.join(DSH_HOME, 'sessions')
const INDEX = path.join(DSH_HOME, 'storages', 'workspace.json')
const TRASH = path.join(DSH_HOME, 'session-trash')

const plugin = await import(new URL('../index.js', import.meta.url).href)

const findings = []
const note = (level, title, detail) => findings.push({ level, title, detail })

// ---- 1. 扫描（会写 titles 缓存，先备份再还原，保证只读）
const cacheFile = path.join(DSH_HOME, 'storages', 'mrbisnb-session-cleaner', 'titles.json')
const cacheBefore = fs.existsSync(cacheFile) ? fs.readFileSync(cacheFile) : null
const scan = plugin.__internal.scan()
if (cacheBefore !== null) fs.writeFileSync(cacheFile, cacheBefore)
else if (fs.existsSync(cacheFile)) fs.rmSync(cacheFile, { force: true })

console.log(`数据目录 ${DSH_HOME}`)
console.log(`会话 ${scan.total} 个 / ${scan.megabytes} MB / 工作区 ${scan.workspacesOnDisk} / 归档 ${scan.archivedCount}`)
console.log(`索引形态 ${scan.compat.indexShape}（ok=${scan.compat.indexOk}）· 格式 ${scan.compat.formats.join(', ')} · zstd=${scan.compat.zstd}`)

// ---- 2. 标题读不出的会话
const blank = scan.sessions.filter((item) => item.empty === true)
const untitled = scan.sessions.filter((item) => item.title === '' && item.label === '' && item.empty !== true)
if (blank.length > 0) note('info', `${blank.length} 个空会话（只有会话头、没有消息，无标题属正常）`, blank.slice(0, 3).map((item) => item.id).join(', '))
if (untitled.length > 0) {
  note('warn', `${untitled.length} 个有内容的会话读不出标题`, untitled.slice(0, 5).map((item) => `${item.id} (${item.format})`).join(', '))
}
if (scan.compat.unreadable > 0) note('warn', `${scan.compat.unreadable} 个会话文件解不开`, '可能是新版压缩格式')

// ---- 3. 同一会话 ID 出现在多个工作区
const byId = new Map()
for (const item of scan.sessions) byId.set(item.id, [...(byId.get(item.id) ?? []), item.workspace])
const dupes = [...byId.entries()].filter(([, list]) => list.length > 1)
if (dupes.length > 0) note('risk', `${dupes.length} 个会话 ID 在多个工作区重复`, dupes.slice(0, 3).map(([id, list]) => `${id}: ${list.join(' / ')}`).join('; '))

// ---- 4. 索引指向但磁盘上不存在的会话（幽灵引用）
const indexRaw = fs.existsSync(INDEX) ? fs.readFileSync(INDEX, 'utf8') : ''
let indexJson = null
try { indexJson = JSON.parse(indexRaw) } catch { note('warn', '索引不是合法 JSON', INDEX) }
const indexRefs = new Set()
const collect = (node, depth = 0) => {
  if (node === null || typeof node !== 'object' || depth > 6) return
  for (const [key, value] of Object.entries(node)) {
    if (Array.isArray(value) && /sessionid/i.test(key)) for (const id of value) if (typeof id === 'string') indexRefs.add(id)
    else collect(value, depth + 1)
  }
}
if (indexJson) collect(indexJson)
const diskIds = new Set(scan.sessions.map((item) => item.id))
const ghosts = [...indexRefs].filter((id) => !diskIds.has(id))
const orphans = [...diskIds].filter((id) => !indexRefs.has(id))
if (ghosts.length > 0) note('warn', `${ghosts.length} 个索引引用在磁盘上没有对应目录`, ghosts.slice(0, 3).join(', '))
if (orphans.length > 0) note('info', `${orphans.length} 个会话目录未被索引登记（机器人/任务工作区的会话本来就不登记，正常）`, orphans.slice(0, 3).join(', '))

// ---- 5. 回收站
let batchDirs = []
try { batchDirs = fs.readdirSync(TRASH, { withFileTypes: true }).filter((entry) => entry.isDirectory()) } catch { /* 无回收站 */ }
const emptyBatches = batchDirs.filter((entry) => !fs.readdirSync(path.join(TRASH, entry.name), { withFileTypes: true }).some((item) => item.isDirectory()))
if (emptyBatches.length > 0) note('warn', `${emptyBatches.length} 个空批次目录留在回收站`, emptyBatches.slice(0, 3).map((entry) => entry.name).join(', '))
const trashList = plugin.__internal.trashList()
if (trashList.total !== 0 || trashList.batches !== 0) {
  const noMeta = trashList.entries.filter((entry) => entry.from === '')
  note(noMeta.length > 0 ? 'risk' : 'info', `回收站 ${trashList.total} 条 / ${trashList.batches} 个批次`,
    noMeta.length > 0 ? `${noMeta.length} 条缺 manifest，原路径未知` : '')
}

// ---- 6. 索引备份与临时文件残留
const storages = path.join(DSH_HOME, 'storages')
let bak = []
try { bak = fs.readdirSync(storages).filter((name) => name.startsWith('workspace.json.bak-stamp-')) } catch { /* 无 */ }
if (bak.length > 0) note('info', `${bak.length} 个索引自动备份文件`, bak.slice(-2).join(', '))

// ---- 7. 标题缓存体积
if (fs.existsSync(cacheFile)) {
  const kb = Math.round(fs.statSync(cacheFile).size / 1024)
  note(kb > 512 ? 'warn' : 'info', `标题缓存 ${kb} KB`, cacheFile)
}

const icon = { risk: '⚠', warn: '!', info: '·' }
console.log('\n体检结果：')
if (findings.length === 0) console.log('  没发现异常')
for (const item of findings) console.log(`  ${icon[item.level]} ${item.title}${item.detail ? ` — ${item.detail}` : ''}`)

const risks = findings.filter((item) => item.level !== 'info').length
process.exit(risks > 0 ? 0 : 0)