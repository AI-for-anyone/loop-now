// Bundles the program into dist/: main.js with all of its code, the picture libraries' WebAssembly, the font for signs, and the licenses
// of what is in them. Go starts it with `node dist/main.js --fonts <folder>`; no node_modules are needed.
//   --with-fonts   also copies the editor's fonts into dist/fonts, for a server that has no console with them (the Docker image)
import { copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'

const root = import.meta.dirname
const dist = join(root, 'dist')
const modules = join(root, 'node_modules')

// Parts of the editor that only its window needs. They come with it because it is one package.
const windowOnly = /@excalidraw\/excalidraw\/dist\/prod\/(locales\/|chunk-TLUEWKHD|subset-|png-worker|minimap-|components\/TTDDialog|data\/image)/
const lean = {
  name: 'lean',
  setup(build) {
    build.onLoad({ filter: windowOnly }, () => ({ contents: 'export default {}', loader: 'js' }))
    // The variant for Node reads its table from a file next to itself.
    build.onLoad({ filter: /unicode-properties\/.*binaryTrie\.node\.js$/ }, ({ path }) => ({ contents: readFileSync(path.replace('.node.js', '.browser.js'), 'utf8'), loader: 'js' }))
  },
}

// What it takes from a package: its name, version, where its source is, and its license.
function license(folder) {
  const { name, version, license, homepage, repository } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
  const file = readdirSync(folder).find((name) => /^(licen[sc]e|copying)/i.test(name))
  const text = file ? readFileSync(join(folder, file), 'utf8').trim() : license === 'MPL-2.0' ? readFileSync(join(root, 'licenses/MPL-2.0.txt'), 'utf8').trim() : `License: ${license}`
  const source = homepage ?? (typeof repository === 'string' ? repository : repository?.url) ?? `https://www.npmjs.com/package/${name}`
  return `${name} ${version}\n${source}\n\n${text}\n`
}

rmSync(dist, { recursive: true, force: true })
mkdirSync(dist)
const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.js',
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  conditions: ['production', 'import'],
  mainFields: ['module', 'main'],
  loader: { '.css': 'empty' },
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'none',
  metafile: true,
  plugins: [lean],
  // Some of the packages are CommonJS, which needs require once bundled into ESM.
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  logLevel: 'warning',
})

copyFileSync(join(modules, '@resvg/resvg-wasm/index_bg.wasm'), join(dist, 'resvg.wasm'))
copyFileSync(join(modules, '@jsquash/webp/codec/dec/webp_dec.wasm'), join(dist, 'webp.wasm'))
copyFileSync(join(modules, 'dejavu-fonts-ttf/ttf/DejaVuSans.ttf'), join(dist, 'DejaVuSans.ttf'))
const packages = new Set([join(modules, '@resvg/resvg-wasm'), join(modules, 'dejavu-fonts-ttf')])
for (const [path, { bytesInOutput }] of Object.entries(metafile.outputs['dist/main.js'].inputs)) {
  const name = /^node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path)?.[1]
  if (name && bytesInOutput) packages.add(join(modules, name))
}
writeFileSync(join(dist, 'THIRD-PARTY-LICENSES.txt'), [...packages].sort().map(license).join(`\n${'-'.repeat(80)}\n\n`))

if (process.argv.includes('--with-fonts')) cpSync(join(modules, '@excalidraw/excalidraw/dist/prod/fonts'), join(dist, 'fonts'), { recursive: true })
