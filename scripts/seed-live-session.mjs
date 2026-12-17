/**
 * 造一个一次性的测试会话（真会话文件、真目录），用于端到端验证删除后
 * 侧栏能否自动刷新。用完必须删掉。
 *
 *   node scripts/seed-live-session.mjs <工作区目录名> [标题]
 *   node scripts/seed-live-session.mjs --remove <会话目录>
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import os from 'node:os'

const HOME = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
const args = process.argv.slice(2)

if (args[0] === '--remove') {
  const target = args[1]
  if (!target) {
    console.error('需要会话目录')
    process.exitCode = 1
  } else {
    fs.rmSync(target, { recursive: true, force: true })
    console.log(`已删除 ${target}`)
  }
} else {
  const workspace = args[0]
  const title = args[1] ?? '插件自测会话（可删）'
  if (!workspace) {
    console.error('需要工作区目录名')
    process.exitCode = 1
  } else {
    const id = `session-${Date.now().toString(16).slice(-8)}-0000-4000-8000-00000000beef`
    const dir = path.join(HOME, 'sessions', workspace, id)
    fs.mkdirSync(dir, { recursive: true })
    const events = [
      { type: 'session', id, version: 4, createdAt: new Date().toISOString(), cwd: path.join(HOME, 'sessions', workspace), origin: 'user', isSeeded: false, delegationDepth: 0 },
      { type: 'user/message', data: { content: [{ type: 'text', text: title }] }, at: new Date().toISOString() },
      { type: 'assistant/message', data: { content: [{ type: 'text', text: '测试会话，用于验证删除后侧栏是否自动刷新。' }] }, at: new Date().toISOString() },
    ]
    const payload = events.map((event) => `${JSON.stringify(event)}\n`).join('')
    const frame = zlib.zstdCompressSync(Buffer.from(payload))
    fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), frame)
    console.log(JSON.stringify({ id, dir, workspace, title }))
  }
}
