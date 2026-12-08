// SPDX-License-Identifier: MIT
/**
 * 在指定目录里造一个最小可用的假 home（.dsh\sessions\alpha\<id>），
 * 供 scripts\relocation-check.mjs 验证“插件搬走后仍能靠环境变量找到数据”。
 *
 *   node scripts\seed-fake-home.mjs <home 目录>
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const home = process.argv[2]
if (!home) {
  console.error('用法: node scripts/seed-fake-home.mjs <home 目录>')
  process.exit(1)
}

const id = 'session-12345678-1234-4123-8123-123456789abc'
const dir = path.join(home, '.dsh', 'sessions', 'alpha', id)
fs.mkdirSync(dir, { recursive: true })
const events = [
  { type: 'session', id, version: 4, createdAt: '2026-12-01T10:00:00Z', cwd: 'C:/work', origin: 'user' },
  { type: 'user/message', data: { content: [{ type: 'text', text: '迁移验证用的会话' }] } },
]
const body = `${events.map((event) => JSON.stringify(event)).join('\n')}\n`
fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(body)))
console.log(`已生成 ${join2(dir)}`)

function join2(value) { return value.replaceAll('/', '\\') }