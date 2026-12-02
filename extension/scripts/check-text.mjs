// Checks the extension's text: what the person reads comes only from the copy tables (static/_locales/<locale>/
// messages.json), both tables have the same keys, the English one has no Chinese, and the source has no Chinese string
// (comments are checked by web's check:text, which scans this folder too).
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const CJK = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/
const problems = []
const table = (locale) => JSON.parse(readFileSync(join(root, 'static', '_locales', locale, 'messages.json'), 'utf8'))
const en = table('en')
const zh = table('zh_CN')
for (const [key, v] of Object.entries(en)) {
  if (CJK.test(v.message)) problems.push(`_locales/en: ${key} has Chinese`)
  if (!(key in zh)) problems.push(`_locales/zh_CN: ${key} is missing`)
}
for (const key of Object.keys(zh)) if (!(key in en)) problems.push(`_locales/en: ${key} is missing`)
for (const dir of ['src', 'static']) {
  for (const name of readdirSync(join(root, dir), { recursive: true })) {
    if (!/\.(ts|js|html|css|json)$/.test(name) || name.startsWith('_locales')) continue
    const lines = readFileSync(join(root, dir, name), 'utf8').split('\n')
    lines.forEach((line, i) => {
      if (CJK.test(line)) problems.push(`${dir}/${name}:${i + 1}: Chinese outside the copy tables`)
    })
  }
}
for (const p of problems) console.error(p)
if (problems.length > 0) {
  console.error(`${problems.length} problem(s): put text the person reads in static/_locales.`)
  process.exitCode = 1
}
