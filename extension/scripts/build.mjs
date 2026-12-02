// Builds the extension into dist/, the folder Loop Now ships (next to loop-server as browser-extension/) and copies
// for the person to load in Chrome: the compiled scripts, the static files, the manifest with the package's version,
// and build-id.txt, a hash of everything else that is also stamped into background.js (BUILD_ID) so a running copy
// can tell that its folder was replaced by another build.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dist = join(root, 'dist')
rmSync(dist, { recursive: true, force: true })
execFileSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(root, 'tsconfig.json')], { stdio: 'inherit' })
cpSync(join(root, 'static'), dist, { recursive: true })

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'))
manifest.version = pkg.version
writeFileSync(join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? files(p) : [p]
  })
}
const hash = createHash('sha256')
for (const f of files(dist).sort()) {
  hash.update(relative(dist, f).split('\\').join('/'))
  hash.update('\0')
  hash.update(readFileSync(f))
}
const id = hash.digest('hex').slice(0, 16)
const bg = join(dist, 'background.js')
const source = readFileSync(bg, 'utf8')
if (!source.includes("'__BUILD_ID__'")) throw new Error('background.js has no BUILD_ID to stamp')
writeFileSync(bg, source.replace("'__BUILD_ID__'", JSON.stringify(id)))
writeFileSync(join(dist, 'build-id.txt'), id + '\n')
console.log(`built ${relative(process.cwd(), dist) || dist}: version ${pkg.version}, build ${id}`)
