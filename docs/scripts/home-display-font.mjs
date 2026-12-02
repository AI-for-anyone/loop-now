// Builds the home page's Chinese display font: ZCOOL QingKe HuangYou cut to the characters the Chinese headings use,
// so a phone loads one small file instead of the console's frequency slices that hold them (about 250 KB).
//
//   node docs/scripts/home-display-font.mjs
//
// Needs HarfBuzz's hb-subset on PATH (Homebrew: harfbuzz) and Node 24 (it imports copy.ts directly). The source is
// the font file pinned in web/scripts/fonts/fonts.lock.json, checked against its SHA-256 and cached outside the
// repository. Writes docs/.vitepress/theme/home/fonts/zcool-home.woff and zcool-home.json (the characters as a
// unicode-range, read by config.ts). Run it again after changing a Chinese heading; until then a new character still
// shows in the right face, from the console's slices.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const outDir = join(repo, 'docs/.vitepress/theme/home/fonts')
const lock = JSON.parse(readFileSync(join(repo, 'web/scripts/fonts/fonts.lock.json'), 'utf8'))
const source = lock.fonts.find((font) => font.family === 'ZCOOL QingKe HuangYou').source

// 1. The pinned source font.
const cacheDir = join(tmpdir(), 'loop-now-fonts')
const sourceFile = join(cacheDir, source.file)
const sha256 = (data) => createHash('sha256').update(data).digest('hex')
if (!existsSync(sourceFile) || sha256(readFileSync(sourceFile)) !== source.sha256) {
  mkdirSync(cacheDir, { recursive: true })
  const response = await fetch(source.url)
  if (!response.ok) throw new Error(`download ${source.url}: ${response.status}`)
  writeFileSync(sourceFile, Buffer.from(await response.arrayBuffer()))
}
if (sha256(readFileSync(sourceFile)) !== source.sha256) throw new Error(`${source.file} does not match the SHA-256 in fonts.lock.json`)

// 2. The characters: every Chinese heading set in the display face, printable ASCII and common Chinese punctuation.
const { homeCopy } = await import(join(repo, 'docs/.vitepress/theme/home/copy.ts'))
const zh = homeCopy.zh
const headings = [
  ...zh.hero.title.map((line) => line.text),
  ...zh.video.title,
  zh.install.title.before,
  zh.install.title.after,
  zh.features.title,
  ...zh.features.rows.flatMap((row) => [row.title.before, row.title.mark, row.title.after]),
  zh.oss.small,
  zh.final.title
]
const codes = new Set()
for (let c = 0x20; c <= 0x7e; c++) codes.add(c)
for (const ch of '，。、：；！？（）《》“”‘’—…·' + headings.join('')) codes.add(ch.codePointAt(0))
const sorted = [...codes].sort((a, b) => a - b)
const text = String.fromCodePoint(...sorted)

// 3. Subset with HarfBuzz.
const workDir = join(cacheDir, 'home-subset')
mkdirSync(workDir, { recursive: true })
writeFileSync(join(workDir, 'chars.txt'), text)
const ttf = join(workDir, 'zcool-home.ttf')
execFileSync('hb-subset', [`--font-file=${sourceFile}`, `--text-file=${join(workDir, 'chars.txt')}`, `--output-file=${ttf}`, '--no-hinting'])

// 4. Wrap the TrueType file as WOFF 1.0 (each table zlib-compressed when that is smaller).
function woff(sfnt) {
  const numTables = sfnt.readUInt16BE(4)
  const tables = []
  for (let i = 0; i < numTables; i++) {
    const at = 12 + i * 16
    const offset = sfnt.readUInt32BE(at + 8)
    const length = sfnt.readUInt32BE(at + 12)
    const data = sfnt.subarray(offset, offset + length)
    const packed = deflateSync(data, { level: 9 })
    tables.push({ tag: sfnt.subarray(at, at + 4), checksum: sfnt.readUInt32BE(at + 4), length, data: packed.length < length ? packed : data })
  }
  const pad4 = (n) => (n + 3) & ~3
  let offset = 44 + 20 * numTables
  let sfntSize = 12 + 16 * numTables
  const directory = Buffer.alloc(20 * numTables)
  tables.forEach((table, i) => {
    table.tag.copy(directory, i * 20)
    directory.writeUInt32BE(offset, i * 20 + 4)
    directory.writeUInt32BE(table.data.length, i * 20 + 8)
    directory.writeUInt32BE(table.length, i * 20 + 12)
    directory.writeUInt32BE(table.checksum, i * 20 + 16)
    table.offset = offset
    offset += pad4(table.data.length)
    sfntSize += pad4(table.length)
  })
  const out = Buffer.alloc(offset)
  out.write('wOFF', 0, 'latin1')
  out.writeUInt32BE(sfnt.readUInt32BE(0), 4)
  out.writeUInt32BE(offset, 8)
  out.writeUInt16BE(numTables, 12)
  out.writeUInt32BE(sfntSize, 16)
  out.writeUInt16BE(1, 20)
  directory.copy(out, 44)
  for (const table of tables) table.data.copy(out, table.offset)
  return out
}
mkdirSync(outDir, { recursive: true })
const font = woff(readFileSync(ttf))
writeFileSync(join(outDir, 'zcool-home.woff'), font)

// 5. The unicode-range, as runs.
const runs = []
for (const code of sorted) {
  const last = runs.at(-1)
  if (last && last[1] === code - 1) last[1] = code
  else runs.push([code, code])
}
const hex = (n) => n.toString(16).toUpperCase()
const unicodeRange = runs.map(([a, b]) => (a === b ? `U+${hex(a)}` : `U+${hex(a)}-${hex(b)}`)).join(', ')
writeFileSync(
  join(outDir, 'zcool-home.json'),
  `${JSON.stringify({ source: { url: source.url, sha256: source.sha256 }, characters: sorted.length, unicodeRange }, null, 2)}\n`
)
console.log(`zcool-home.woff: ${font.length} bytes, ${sorted.length} characters`)
