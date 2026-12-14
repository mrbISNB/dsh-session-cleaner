/**
 * 把某个会话文件里的事件按类型打印出来，用于核对预览用到的事件结构。
 * 用法：node scripts/dump-events.mjs <session.v4.jsonl.zstd> [类型前缀]
 */
import fs from 'node:fs'
import zlib from 'node:zlib'

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function inflate(buf) {
  const starts = []
  let at = 0
  while (true) {
    const hit = buf.indexOf(ZSTD_MAGIC, at)
    if (hit < 0) break
    starts.push(hit)
    at = hit + 4
  }
  if (starts.length === 0) return [zlib.zstdDecompressSync(buf).toString('utf8')]
  const out = []
  for (let i = 0; i < starts.length; i += 1) {
    const from = starts[i]
    const to = i + 1 < starts.length ? starts[i + 1] : buf.length
    try { out.push(zlib.zstdDecompressSync(buf.subarray(from, to)).toString('utf8')) } catch { /* 跳过坏帧 */ }
  }
  return out
}

const [file, only] = process.argv.slice(2)
if (!file) {
  console.error('用法：node scripts/dump-events.mjs <会话文件> [类型前缀]')
  process.exit(1)
}

const events = []
for (const chunk of inflate(fs.readFileSync(file))) {
  for (const line of chunk.split('\n')) {
    if (!line.trim()) continue
    try { events.push(JSON.parse(line)) } catch { /* 帧边界上的半行 */ }
  }
}

const counts = {}
for (const event of events) {
  const type = event?.type ?? '(无)'
  counts[type] = (counts[type] ?? 0) + 1
}
console.log('事件总数', events.length)
console.log(Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} × ${v}`).join('\n'))

if (only) {
  const sample = events.find((event) => String(event?.type).startsWith(only))
  console.log('\n样例：')
  console.log(JSON.stringify(sample, null, 2).slice(0, 1600))
}
