// The drawing editor's package (features/drawings) in the build: its fonts, served from Loop Now's own address, and its code without the
// one other address it would ask when a font is missing here and without the pages a drawing can carry. The folder carries the version, so
// the files may be cached forever.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

const webDir = join(import.meta.dirname, '..')
export const packageDir = join(webDir, 'node_modules/@excalidraw/excalidraw')
const codeDir = join(packageDir, 'dist/prod')
const fontsDir = join(codeDir, 'fonts')

// Who made each font, as the font files say; the package itself brings no license files. All but two are under the Open Font License.
const openFonts: Record<string, string> = {
  Assistant: 'Copyright 2020 The Assistant Project Authors (https://github.com/hafontia/Assistant).\nCopyright 2010 The Source Sans Pro Authors (https://github.com/adobe-fonts/source-sans-pro), with Reserved Font Name \'Source\'.',
  Cascadia: 'Copyright 2020 Microsoft Corporation (https://github.com/microsoft/cascadia-code).',
  Excalifont: 'Copyright (c) 2024 by Excalidraw (https://plus.excalidraw.com/excalifont).',
  Lilita: 'Copyright (c) 2011 Juan Montoreano (juan@remolacha.biz), with Reserved Font Names "Lilita One".',
  Nunito: 'Copyright 2014 The Nunito Project Authors (https://github.com/googlefonts/nunito).',
  Virgil: 'Copyright (c) 2011 by Your Own Font Foundry.',
  Xiaolai: 'Copyright 2020 LXGW (https://github.com/lxgw/kose-font).',
}

const mitFonts: Record<string, string> = {
  ComicShanns: 'Copyright (c) 2018 Shannon Miwa\nCopyright (c) 2023 Jesus Gonzalez\nCopyright (c) 2023 Rodrigo Batista de Moraes\nCopyright (c) 2024 Fini Jastrow\nCopyright (c) 2024 Kyle Beechly',
}

function fontLicense(family: string): string {
  if (openFonts[family]) {
    // The license's own text, as it already comes with the console's fonts.
    const terms = readFileSync(join(webDir, 'public/fonts/jetbrains-mono/OFL.txt'), 'utf8')
    return `${openFonts[family]}\n\n${terms.slice(terms.indexOf('This Font Software is licensed'))}`
  }
  if (mitFonts[family]) {
    const terms = readFileSync(join(packageDir, 'LICENSE'), 'utf8')
    return `MIT License\n\n${mitFonts[family]}\n\n${terms.slice(terms.indexOf('Permission is hereby granted'))}`
  }
  // The same release of the same font comes with pdf.js, with its license.
  if (family === 'Liberation') return readFileSync(join(webDir, 'node_modules/pdfjs-dist/standard_fonts/LICENSE_LIBERATION'), 'utf8')
  throw new Error(`No license is known for the font ${family} of @excalidraw/excalidraw: read it from the font's own files and add it here`)
}

const { version } = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as { version: string }
// Where the editor finds its fonts, below the console's base address (window.EXCALIDRAW_ASSET_PATH).
export const excalidrawFolder = `assets/excalidraw-${version}/`

// The name in the build output of every file, and what is in it.
export function excalidrawFiles(): Map<string, Uint8Array | string> {
  const files = new Map<string, Uint8Array | string>()
  for (const family of readdirSync(fontsDir)) {
    const at = `${excalidrawFolder}fonts/${family}/`
    for (const name of readdirSync(join(fontsDir, family))) files.set(at + name, readFileSync(join(fontsDir, family, name)))
    files.set(`${at}LICENSE.txt`, fontLicense(family))
  }
  return files
}

const otherSite = 'https://esm.sh/'

// The editor lists esm.sh behind the address it is given, for every font. Without that, a missing font is just a missing font.
export function withoutOtherSites(code: string): string {
  if (!code.includes(otherSite)) return code
  const own = code.replace(/([\w$]+)\.push\(new URL\([\w$]+,\s*[\w$]+\.ASSETS_FALLBACK_URL\)\),\1/, '$1')
  if (own === code) throw new Error(`@excalidraw/excalidraw asks ${otherSite} for fonts in a new way: change withoutOtherSites (scripts/excalidraw-files.ts)`)
  return own.replaceAll(otherSite, '/')
}

// A frame that Excalidraw's AI has filled carries its page in the drawing, and the editor shows it, with its scripts, as soon as the
// drawing is open. Loop Now does not make such frames; one in a drawing from somebody else stays empty.
export function withoutStrangersPages(code: string): string {
  if (!code.includes('srcDoc:')) return code
  const own = code.replace(/srcDoc:([\w$]+)\?\.type==="document"\?\1\.srcdoc\(this\.state\.theme\):void 0/, 'srcDoc:void 0')
  if (own === code) throw new Error('@excalidraw/excalidraw fills the srcDoc of a frame in a new way: change withoutStrangersPages (scripts/excalidraw-files.ts)')
  return own
}

// The files of the package that its background workers load and the editor does too. In the build they have to stay in a file of their own:
// together with the editor, a worker would load the editor as well, which needs a page, and not start.
export function workerBase(): string[] {
  const importsOf = (name: string) => [...readFileSync(join(codeDir, name), 'utf8').matchAll(/(?:\bfrom|\bimport)\s*"\.\/([^"]+)"/g)].map((match) => match[1]!)
  const workers = readdirSync(codeDir).filter((name) => name.endsWith('-worker.chunk.js'))
  const editor = importsOf('index.js')
  return [...new Set(workers.flatMap(importsOf))].filter((name) => editor.includes(name))
}

const inPackage = (id: string) => /\/@excalidraw\/excalidraw\/dist\/prod\/(.+)$/.exec(id)?.[1]

export function isWorkerBase(): (id: string) => boolean {
  const names = new Set(workerBase())
  return (id) => names.has(inPackage(id) ?? '')
}

export function excalidrawCode(): Plugin {
  return {
    name: 'loop-now-excalidraw-code',
    config: () => ({ define: { 'import.meta.env.VITE_LOOP_NOW_DRAWING_FILES': JSON.stringify(excalidrawFolder) } }),
    transform(code, id) {
      if (inPackage(id) === undefined) return null
      const own = withoutStrangersPages(withoutOtherSites(code))
      return own === code ? null : { code: own, map: null }
    },
  }
}

export const EXCALIDRAW_FONTS = 'loop-now-excalidraw-fonts'

export function excalidrawFonts(): Plugin {
  let base = '/'
  return {
    name: EXCALIDRAW_FONTS,
    configResolved(config) {
      base = config.base
    },
    configureServer(server) {
      const files = excalidrawFiles()
      server.middlewares.use((request, response, next) => {
        const file = files.get((request.url ?? '').split('?')[0]!.slice(base.length))
        if (file === undefined) return next()
        response.end(file)
      })
    },
    generateBundle() {
      for (const [fileName, source] of excalidrawFiles()) this.emitFile({ type: 'asset', fileName, source })
    },
  }
}
