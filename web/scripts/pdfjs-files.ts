// What pdf.js loads by name while it shows a PDF (features/file-panel/viewers/pdf-view.ts), copied from its package into the build
// and served by the dev server: character maps for fonts a PDF names without containing them, the standard fonts, a color profile
// and the picture decoders. Nothing comes from another site. The folder carries the version, so the files may be cached forever.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

const packageDir = join(import.meta.dirname, '../node_modules/pdfjs-dist')
// All of a folder, or the files that match: the engine for scripts inside a PDF (quickjs) stays out, and so do the decoders for
// browsers without WebAssembly.
const folders: Record<string, RegExp> = {
  cmaps: /./,
  standard_fonts: /./,
  iccs: /./,
  wasm: /^(jbig2|openjpeg|qcms_bg)\.wasm$|^LICENSE_(PDFJS_)?(JBIG2|OPENJPEG|QCMS)$/,
}

// The name in the build output of every file, and where it is now.
export function pdfjsFiles(): Map<string, string> {
  const { version } = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as { version: string }
  const files = new Map<string, string>()
  for (const [folder, wanted] of Object.entries(folders)) {
    for (const name of readdirSync(join(packageDir, folder)).filter((file) => wanted.test(file))) {
      files.set(`assets/pdfjs-${version}/${folder}/${name}`, join(packageDir, folder, name))
    }
  }
  return files
}

export function pdfjsAssets(): Plugin {
  let base = '/'
  return {
    name: 'loop-now-pdfjs-assets',
    configResolved(config) {
      base = config.base
    },
    configureServer(server) {
      const files = pdfjsFiles()
      server.middlewares.use((request, response, next) => {
        const path = files.get((request.url ?? '').split('?')[0]!.slice(base.length))
        if (!path) return next()
        if (path.endsWith('.wasm')) response.setHeader('Content-Type', 'application/wasm')
        response.end(readFileSync(path))
      })
    },
    generateBundle() {
      for (const [fileName, path] of pdfjsFiles()) this.emitFile({ type: 'asset', fileName, source: readFileSync(path) })
    },
  }
}
