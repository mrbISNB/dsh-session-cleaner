import fs from 'node:fs'
import path from 'node:path'

const home = process.argv[2]
const sessions = path.join(home, 'sessions')
const storages = path.join(home, 'storages')

let disk = []
for (const ws of fs.readdirSync(sessions, { withFileTypes: true })) {
  if (!ws.isDirectory()) continue
  const wsDir = path.join(sessions, ws.name)
  for (const id of fs.readdirSync(wsDir, { withFileTypes: true })) {
    if (id.isDirectory()) disk.push(`${ws.name}/${id.name}`)
  }
}
console.log(`${home}`)
console.log(`磁盘会话 ${disk.length} 个，工作区目录 ${fs.readdirSync(sessions, { withFileTypes: true }).filter((e) => e.isDirectory()).length} 个`)

const summarize = (file) => {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return `${path.basename(file)}: 读不到` }
  let parsed = null
  try { parsed = JSON.parse(text) } catch (error) { return `${path.basename(file)}: JSON 损坏 ${error.message}` }
  const ids = new Set()
  const collect = (value) => {
    if (Array.isArray(value)) { for (const item of value) if (typeof item === 'string' && /^[a-z]/.test(item)) ids.add(item) }
  }
  const tables = parsed?.tables?.workspaces
  let workspaceCount = 0
  if (tables && typeof tables === 'object') {
    workspaceCount = Object.keys(tables).length
    for (const record of Object.values(tables)) collect(record?.sessionIds)
  } else if (Array.isArray(parsed?.workspaces)) {
    workspaceCount = parsed.workspaces.length
    for (const record of parsed.workspaces) collect(record?.sessionIds)
  } else if (parsed && typeof parsed === 'object') {
    const values = Object.values(parsed).filter((value) => value && typeof value === 'object' && Array.isArray(value.sessionIds))
    workspaceCount = values.length
    for (const record of values) collect(record.sessionIds)
  }
  collect(parsed?.global?.archivedSessionIds)
  const onDisk = disk.filter((entry) => ids.has(entry.split('/')[1])).length
  return `${path.basename(file)}: ${text.length} 字节, 工作区 ${workspaceCount}, 引用会话 ${ids.size}, 其中磁盘上存在 ${onDisk}`
}

for (const name of fs.readdirSync(storages)) {
  if (name.startsWith('workspace.json')) console.log('  ' + summarize(path.join(storages, name)))
}

const missing = disk.filter((entry) => {
  const id = entry.split('/')[1]
  return !fs.readFileSync(path.join(storages, 'workspace.json'), 'utf8').includes(id)
})
console.log(`磁盘上有、当前索引里没有的会话：${missing.length} 个`)
for (const entry of missing.slice(0, 10)) console.log('  ' + entry)