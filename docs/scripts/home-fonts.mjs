// Cuts the home page's fonts to the characters the page uses. English is set in Mona Sans, a little expanded for
// headlines; Chinese in Glow Sans SC Extended, which has the same width and weight, so both scripts read as one set.
//
//   node docs/scripts/home-fonts.mjs
//
// Run it again after changing Chinese text in copy.ts: a character that is missing here falls back to the device's own
// Chinese face. Needs HarfBuzz's hb-subset (Homebrew: harfbuzz) and unzip on PATH, and Node 24 (it imports copy.ts
// directly); npm fetches the WOFF2 encoder for the run. The sources (SIL Open Font License 1.1, notices in
// docs/public/home/fonts-OFL.txt) are pinned below and cached outside the repository; the first run downloads 70 MB.
// Writes docs/.vitepress/theme/home/fonts/*.woff2. The cuts carry no font name, as "Mona" is reserved for the original.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const mona = {
  file: 'MonaSans.ttf',
  url: 'https://raw.githubusercontent.com/google/fonts/8b0a1d0f5983c89bc2b93f1b5fb55f9e252744b5/ofl/monasans/MonaSans%5Bwdth%2Cwght%5D.ttf',
  sha256: 'fd6e79634b5ae804a45aac7e2e3c2a325b41291fba59034f4732b0135b8475b3'
}
const glow = {
  file: 'GlowSansSC-Extended.zip',
  url: 'https://github.com/welai/glow-sans/releases/download/v0.93/GlowSansSC-Extended-v0.93.zip',
  sha256: '3bdeb1dae573c87ace447a4dbad4482dc516c5aeede4a7a8f21ca4b181456422'
}
const encoder = 'wawoff2@2.0.1'

const here = dirname(fileURLToPath(import.meta.url))
const outDir = join(here, '../.vitepress/theme/home/fonts')
const work = join(tmpdir(), 'loop-now-fonts')
mkdirSync(work, { recursive: true })
mkdirSync(outDir, { recursive: true })

async function pinned({ file, url, sha256 }) {
  const path = join(work, file)
  const matches = () => existsSync(path) && createHash('sha256').update(readFileSync(path)).digest('hex') === sha256
  if (!matches()) {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`download ${url}: ${response.status}`)
    writeFileSync(path, Buffer.from(await response.arrayBuffer()))
  }
  if (!matches()) throw new Error(`${file} does not match its SHA-256`)
  return path
}

// The Chinese characters of the page, and those of the texts set in the heavier cut: headings, buttons, tabs and names.
// What the pictures show, written for screen readers, is not set in any font.
const unseen = /\.(tabs\.\d+|tasks|phone)\.alt$/
const heavy = /\.(title|name|download|tryDemo|star|copy|copied|agent|android|iphone|product|docs|community)(\.\d+)?$|\.(steps|captions|asks)\./
const all = new Set()
const strong = new Set()
;(function collect(value, path) {
  if (typeof value === 'object') return Object.entries(value).forEach(([key, inner]) => collect(inner, `${path}.${key}`))
  if (unseen.test(path)) return
  for (const character of value) {
    if (character.codePointAt(0) < 0x2e80) continue
    all.add(character)
    if (heavy.test(path)) strong.add(character)
  }
})((await import(join(here, '../.vitepress/theme/home/copy.ts'))).homeCopy.zh, '')
for (const character of '中文') all.add(character), strong.add(character) // the film's language tab (HomeVideo.vue)

const latin = '20-7E,A0,A9,B7,2013,2014,2018,2019,201C,201D,2026,2192,2193'
const codes = (characters) => [...characters].map((character) => character.codePointAt(0).toString(16)).sort().join()
const faces = [
  { out: 'ln-latin-display', source: mona, axes: 'wdth=118,wght=535', characters: latin, features: 'kern' },
  { out: 'ln-latin-text', source: mona, axes: 'wdth=100,wght=400:600', characters: latin, features: 'kern,tnum' },
  { out: 'ln-han-display', source: glow, member: 'GlowSansSC-Extended-Medium.otf', characters: codes(strong), features: 'kern,palt' },
  { out: 'ln-han-text', source: glow, member: 'GlowSansSC-Extended-Book.otf', characters: codes(all), features: 'kern,palt' }
]
for (const face of faces) {
  let font = await pinned(face.source)
  if (face.member) {
    execFileSync('unzip', ['-o', '-q', font, face.member, '-d', work])
    font = join(work, face.member)
  }
  const cut = join(work, `${face.out}.sfnt`)
  execFileSync('hb-subset', [
    font,
    ...(face.axes ? [`--variations=${face.axes}`] : []),
    `--unicodes=${face.characters}`,
    `--layout-features=${face.features}`,
    '--name-IDs=0,13,14',
    '--no-hinting',
    '--desubroutinize',
    '-o',
    cut
  ])
  const out = join(outDir, `${face.out}.woff2`)
  execFileSync('npm', ['exec', '--yes', `--package=${encoder}`, '--', 'woff2_compress.js', cut, out], { cwd: work, stdio: 'inherit' })
  console.log(`${face.out}.woff2: ${statSync(out).size} bytes`)
}
console.log(`${all.size} Chinese characters, ${strong.size} of them in the heavier cut`)
