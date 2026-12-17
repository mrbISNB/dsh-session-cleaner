/**
 * 在 rc.3 的 app.asar 里查 sessions 服务是怎么注册/暴露的。
 *
 *   node scripts/asar-grep.mjs "正则" [上下文长度]
 */

import fs from 'node:fs'

const asar = process.env.DSH_ASAR ?? 'E:\\AI\\dsh\\DSH-0.3.0-rc.3\\resources\\app.asar'
const pattern = process.argv[2] ?? "provide\\(`sessions`\\)"
const pad = Number(process.argv[3] ?? 120)

const text = fs.readFileSync(asar).toString('utf8')
const hits = [...text.matchAll(new RegExp(pattern, 'gu'))]
console.log(`命中 ${hits.length} 处`)
for (const hit of hits.slice(0, 8)) {
  const start = Math.max(0, (hit.index ?? 0) - pad)
  const snippet = text.slice(start, start + pad * 2)
  console.log('---')
  console.log(snippet.replace(/\r?\n/gu, ' '))
}
