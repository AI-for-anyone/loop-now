// Check dist/ after npm run build: no external font URLs may appear, @font-face may only reference same-origin files,
// and every font's license ships with the build output, as do the files pdf.js loads while it shows a PDF and the drawing editor's fonts.
// The drawing editor's background workers must load nothing that needs a page.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { excalidrawFiles } from './excalidraw-files.ts'
import { pdfjsFiles } from './pdfjs-files.ts'

const webDir = fileURLToPath(new URL('../', import.meta.url))
const distDir = join(webDir, 'dist')
const lock = JSON.parse(readFileSync(join(webDir, 'scripts/fonts/fonts.lock.json'), 'utf8'))
const problems = []

function filesUnder(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })
}

if (!existsSync(distDir)) {
  console.error('check-dist: no dist/; run npm run build first')
  process.exit(1)
}

const forbidden = /fonts\.googleapis\.com|fonts\.gstatic\.com|esm\.sh/
for (const file of filesUnder(distDir).filter((path) => /\.(html|css|js)$/.test(path))) {
  const text = readFileSync(file, 'utf8')
  const name = relative(distDir, file)
  if (forbidden.test(text)) problems.push(`${name} contains an external font URL`)
  if (file.endsWith('.css')) {
    for (const [face] of text.matchAll(/@font-face\s*{[^}]*}/g)) {
      if (/url\(\s*['"]?(https?:)?\/\//.test(face)) problems.push(`${name} has an @font-face that references an external URL`)
    }
  }
}

for (const font of lock.fonts) {
  if (!existsSync(join(distDir, 'fonts', font.id, 'OFL.txt'))) problems.push(`fonts/${font.id}/OFL.txt is missing from the build output`)
}

for (const name of [...pdfjsFiles().keys(), ...excalidrawFiles().keys()]) {
  if (!existsSync(join(distDir, name))) problems.push(`${name} is missing from the build output`)
}

// A worker that loads the console's script, or the editor that starts it, stops at the first thing it asks of a page, and the editor does the
// work itself, more slowly (vite.config.ts keeps what they share apart).
const assetsDir = join(distDir, 'assets')
const scripts = new Map(readdirSync(assetsDir).filter((name) => name.endsWith('.js')).map((name) => [name, readFileSync(join(assetsDir, name), 'utf8')]))
const workers = [...scripts.keys()].filter((name) => /-worker\.chunk-[^/]+\.js$/.test(name))
const starts = (name) => workers.some((worker) => new RegExp(`\\bimport\\(["'\`]\\./${worker.replaceAll('.', '\\.')}["'\`]\\)`).test(scripts.get(name) ?? ''))
const main = /<script[^>]* src="[^"]*\/assets\/([^"]+)"/.exec(readFileSync(join(distDir, 'index.html'), 'utf8'))?.[1]
if (workers.length === 0) problems.push('the background workers of the drawing editor are missing from the build output')
for (const worker of workers) {
  const loaded = new Set([worker])
  for (const name of loaded) {
    if (name === main || starts(name)) problems.push(`assets/${worker} loads assets/${name}, which needs a page: it cannot start`)
    else for (const [, next] of (scripts.get(name) ?? '').matchAll(/\b(?:from|import)\s*["'`]\.\/([^"'`]+)["'`]/g)) loaded.add(next)
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`check-dist: ${problem}`)
  process.exit(1)
}
console.log('check-dist: no external font URLs in the build output, all license files, pdf.js files and drawing fonts are present, and the drawing workers stand alone')
