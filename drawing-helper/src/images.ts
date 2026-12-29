// The picture files of a drawing, and the library that makes a PNG of an SVG. It reads pictures inside of the SVG in PNG, JPEG, GIF and
// SVG, but no WebP, and leaves out the texts of an SVG inside.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import decodeWebp, { init as initWebp } from '@jsquash/webp/decode.js'
import type { BinaryFileData } from '@excalidraw/excalidraw/types'
import { initWasm, Resvg } from '@resvg/resvg-wasm'

const shown = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/svg+xml', 'image/webp'])

// The files that can be shown, of what came as the drawing's files.
export function readFiles(files: unknown): Map<string, BinaryFileData> {
  const good = Object.entries((files ?? {}) as Record<string, BinaryFileData | null>).filter(([, file]) => typeof file?.dataURL === 'string' && shown.has(file.mimeType) && file.dataURL.startsWith(`data:${file.mimeType}`))
  return new Map(good as [string, BinaryFileData][])
}

function chunk(name: string, data: Uint8Array): Buffer {
  const all = Buffer.alloc(data.length + 12)
  all.writeUInt32BE(data.length)
  all.write(name, 4, 'latin1')
  all.set(data, 8)
  all.writeUInt32BE(crc32(all.subarray(4, data.length + 8)), data.length + 8)
  return all
}

function writePng({ width, height, data }: { width: number; height: number; data: Uint8ClampedArray }): Buffer {
  const head = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0]) // 8 bits each of red, green, blue and alpha
  head.writeUInt32BE(width)
  head.writeUInt32BE(height, 4)
  const rows = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) rows.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1)
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))])
}

const file = (name: string) => readFileSync(join(import.meta.dirname, name))
let resvg: Promise<void> | undefined
let webp: Promise<void> | undefined

// A PNG of an SVG, in the SVG's size or this wide. Its texts need a font; the drawing's own are outlines.
export async function svgToPng(svg: string | Uint8Array, { texts = false, width }: { texts?: boolean; width?: number } = {}): Promise<Buffer> {
  await (resvg ??= initWasm(file('resvg.wasm')))
  const font = texts ? { fontBuffers: [file('DejaVuSans.ttf')], defaultFontFamily: 'DejaVu Sans' } : undefined
  const drawn = new Resvg(svg, { font, fitTo: width ? { mode: 'width', value: width } : { mode: 'original' } })
  const image = drawn.render()
  try {
    return Buffer.from(image.asPng())
  } finally {
    image.free()
    drawn.free()
  }
}

// The largest a picture in a drawing is: the editor makes larger ones smaller when they are added.
const pictureWidth = 1440

// The address of the same picture as a PNG where the library needs that, null for one that cannot be read.
export async function readable({ mimeType, dataURL }: BinaryFileData): Promise<string | null> {
  const data = () => Uint8Array.from(Buffer.from(dataURL.slice(dataURL.indexOf(',') + 1), /^[^,]*;base64,/.test(dataURL) ? 'base64' : 'utf8'))
  try {
    let png: Buffer
    if (mimeType === 'image/webp') {
      await (webp ??= WebAssembly.compile(file('webp.wasm')).then((module) => initWebp(module)))
      png = writePng(await decodeWebp(data().buffer))
    } else if (mimeType === 'image/svg+xml' && Buffer.from(data()).includes('<text')) png = await svgToPng(data(), { texts: true, width: pictureWidth })
    else return dataURL
    return `data:image/png;base64,${png.toString('base64')}`
  } catch {
    return null
  }
}
