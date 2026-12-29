// Asks the built program how wide the editor's handwriting draws each character, for the server, which draws the progress drawings itself
// (internal/server/progress). Run it when the editor's version changes: node build.mjs --with-fonts && node scripts/letter-widths.mjs
// It writes ../internal/server/progress/widths.json: { width in thousandths of the font's size: characters }, without those that are as
// wide as `usual` says; the server has the same rule.
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const root = join(import.meta.dirname, '..')
const program = spawn(process.execPath, [join(root, 'dist/main.js'), '--fonts', join(root, 'dist/fonts')], { stdio: ['pipe', 'pipe', 'inherit'] })
const answers = createInterface({ input: program.stdout })[Symbol.asyncIterator]()

async function widths(texts) {
  program.stdin.write(`${JSON.stringify({ id: 1, do: 'add', elements: [], add: texts.map((text, at) => ({ type: 'text', id: `t${at}`, x: 0, y: 0, text, fontSize: 1000 })) })}\n`)
  const { ok, result, error } = JSON.parse((await answers.next()).value)
  if (!ok) throw new Error(error)
  const found = new Map(result.changed.map(({ id, width }) => [id, width]))
  return texts.map((_, at) => Math.round(found.get(`t${at}`)))
}

const wide = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Yi}\u3000-\u303f\uff00-\uff60\uffe0-\uffe6]/u
const usual = (character) => (wide.test(character) ? 1000 : character.codePointAt(0) >= 0x1f000 ? 1100 : 600)

const characters = []
for (let code = 0x20; code <= 0x1faff; code++) {
  if (code === 0x3400) code = 0x4e00 // the Chinese characters: a few hundred of them say it for all
  if (code === 0x5000) code = 0xa000
  if (code === 0xac00) code = 0xd700
  if (code === 0xd7a4) code = 0xf900
  if (code === 0x10000) code = 0x1f000
  const character = String.fromCodePoint(code)
  if (!/[\p{Cn}\p{Co}\p{Cs}\p{C}\p{M}\p{Zl}\p{Zp}]/u.test(character)) characters.push(code)
}
const table = new Map()
const [bar] = await widths(['||'])
for (let from = 0; from < characters.length; from += 2000) {
  const some = characters.slice(from, from + 2000)
  const texts = some.map((code) => String.fromCodePoint(code))
  const found = await widths(texts.map((character) => `|${character}|`)) // between two others: a space alone has no width
  some.forEach((code, at) => {
    const width = found[at] - bar
    if (width === usual(texts[at])) return
    const ranges = table.get(width) ?? table.set(width, []).get(width)
    const last = ranges.at(-1)
    if (last?.[1] === code - 1) last[1] = code
    else ranges.push([code, code])
  })
}
program.stdin.end()
const hex = (code) => code.toString(16)
const lines = [...table].sort(([a], [b]) => a - b).map(([width, ranges]) => `  "${width}": "${ranges.map(([from, to]) => (from === to ? hex(from) : `${hex(from)}-${hex(to)}`)).join(' ')}"`)
writeFileSync(join(root, '../internal/server/progress/widths.json'), `{\n${lines.join(',\n')}\n}\n`)
