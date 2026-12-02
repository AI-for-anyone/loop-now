// Packs the build in dist/ for the Chrome Web Store: release/loop-now-chrome-<version>.zip, with manifest.json at the
// top. It checks that the manifest's version is the package's (and the one given with --version, when given) and that
// every language's name and description fit the store's limits, and leaves out what only a development copy has: the
// manifest's key (the store gives the item its own id on the first upload and refuses a key) and loop-now.json. The zip is the same bytes for the same build (fixed file times, sorted).
// Uploading it is done by hand in the Chrome Web Store dashboard.
//
//   npm run build && npm run pack [-- --version 0.3.0]
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dist = join(root, 'dist')

function fail(text) {
  console.error(`pack: ${text}`)
  process.exit(1)
}

const args = process.argv.slice(2)
let expected = ''
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--version' && args[i + 1]) expected = args[++i]
  else fail(`unknown argument ${args[i]} (only --version <x.y.z>)`)
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
let manifest
try {
  manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'))
} catch {
  fail('dist/manifest.json is missing: run npm run build first')
}
if (manifest.version !== pkg.version) fail(`dist/manifest.json has version ${manifest.version}, package.json ${pkg.version}: run npm run build`)
if (expected && manifest.version !== expected) fail(`the extension is ${manifest.version}, not ${expected}: change the version in package.json`)
if (!/^\d+(\.\d+){0,3}$/.test(manifest.version)) fail(`${manifest.version} is not a Chrome extension version (1 to 4 numbers)`)
delete manifest.key

// The Chrome Web Store refuses a name over 75 characters and a description (the listing's summary) over 132, in every
// language the extension has.
const localesDir = join(dist, '_locales')
for (const locale of readdirSync(localesDir)) {
  const messages = JSON.parse(readFileSync(join(localesDir, locale, 'messages.json'), 'utf8'))
  for (const [field, limit] of [['name', 75], ['description', 132]]) {
    const key = /^__MSG_(\w+)__$/.exec(manifest[field])?.[1]
    const text = key ? messages[key]?.message : manifest[field]
    if (typeof text !== 'string' || text.length === 0) fail(`_locales/${locale}: no ${field}`)
    if ([...text].length > limit) fail(`_locales/${locale}: the ${field} has ${[...text].length} characters; the Chrome Web Store allows ${limit}`)
  }
}

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? files(p) : [p]
  })
}
const entries = []
for (const f of files(dist)) {
  const name = relative(dist, f).split('\\').join('/')
  if (name === 'loop-now.json' || name.endsWith('.DS_Store') || name.endsWith('.map')) continue
  const data = name === 'manifest.json' ? Buffer.from(JSON.stringify(manifest, null, 2) + '\n') : readFileSync(f)
  entries.push({ name, data })
}
entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

// A plain zip (deflate, no extras): local headers and data, then the central directory. Times are 1980-01-01 00:00.
const DOS_TIME = 0
const DOS_DATE = (0 << 9) | (1 << 5) | 1
const parts = []
const central = []
let offset = 0
for (const { name, data } of entries) {
  const nameBytes = Buffer.from(name, 'utf8')
  const packed = deflateRawSync(data, { level: 9 })
  const crc = crc32(data)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0x0800, 6) // UTF-8 names
  local.writeUInt16LE(8, 8)
  local.writeUInt16LE(DOS_TIME, 10)
  local.writeUInt16LE(DOS_DATE, 12)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(packed.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(nameBytes.length, 26)
  local.writeUInt16LE(0, 28)
  const dir = Buffer.alloc(46)
  dir.writeUInt32LE(0x02014b50, 0)
  dir.writeUInt16LE(20, 4)
  dir.writeUInt16LE(20, 6)
  dir.writeUInt16LE(0x0800, 8)
  dir.writeUInt16LE(8, 10)
  dir.writeUInt16LE(DOS_TIME, 12)
  dir.writeUInt16LE(DOS_DATE, 14)
  dir.writeUInt32LE(crc, 16)
  dir.writeUInt32LE(packed.length, 20)
  dir.writeUInt32LE(data.length, 24)
  dir.writeUInt16LE(nameBytes.length, 28)
  dir.writeUInt32LE(offset, 42)
  parts.push(local, nameBytes, packed)
  central.push(dir, nameBytes)
  offset += local.length + nameBytes.length + packed.length
}
const centralSize = central.reduce((n, b) => n + b.length, 0)
const end = Buffer.alloc(22)
end.writeUInt32LE(0x06054b50, 0)
end.writeUInt16LE(entries.length, 8)
end.writeUInt16LE(entries.length, 10)
end.writeUInt32LE(centralSize, 12)
end.writeUInt32LE(offset, 16)
const zip = Buffer.concat([...parts, ...central, end])

const out = join(root, 'release', `loop-now-chrome-${manifest.version}.zip`)
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, zip)
const sha = createHash('sha256').update(zip).digest('hex')
writeFileSync(out + '.sha256', `${sha}  loop-now-chrome-${manifest.version}.zip\n`)
console.log(`packed ${relative(process.cwd(), out) || out}: version ${manifest.version}, ${entries.length} files, ${zip.length} bytes, sha256 ${sha}`)
