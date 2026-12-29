// Makes a picture of a drawing, or of some of its elements: the editor's own SVG, and a PNG of that.
import { isTextElement, newElement } from '@excalidraw/element'
import type { ExcalidrawElement, NonDeletedExcalidrawElement } from '@excalidraw/element/types'
import { exportScene } from '@excalidraw/excalidraw'
import { document } from './environment.ts'
import { readable, readFiles, svgToPng } from './images.ts'
import { elementOf, missingCharacters, openScene } from './scene.ts'
import { writeSvg } from './svg.ts'

type Request = {
  elements: unknown; appState?: { viewBackgroundColor?: unknown }; files?: unknown
  format: 'svg' | 'png'; ids?: string[]; dark?: boolean; transparent?: boolean
  scale?: number; maxSize?: number // of a PNG: its size against the drawing's, and what its longer side may have at most
}

const room = 24
// The largest PNG. Its pixels are held in memory, four bytes each.
const longestSide = 8192
const mostPixels = 25_000_000

// Where a picture's file is missing the editor shows a grey box, but leaves it out of an SVG.
function greyBox({ id, x, y, width, height, angle, opacity, frameId, index }: ExcalidrawElement) {
  return { ...newElement({ type: 'rectangle', x, y, width, height, angle, opacity, backgroundColor: '#e7e7e7', strokeColor: 'transparent', fillStyle: 'solid', roughness: 0 }), id, frameId, index } as ExcalidrawElement
}

export async function picture({ elements, appState, files, format, ids, dark = false, transparent = false, scale = 1, maxSize = longestSide }: Request) {
  const { scene } = openScene(elements)
  let shown = scene.getNonDeletedElements()
  if (ids) {
    for (const id of ids) elementOf(scene, id)
    const wanted = new Set(ids)
    shown = shown.filter((element) => {
      const shape = isTextElement(element) && element.containerId ? scene.getNonDeletedElement(element.containerId) : null
      return [element, shape].some((one) => one && (wanted.has(one.id) || (one.frameId && wanted.has(one.frameId))))
    })
  }
  const background = typeof appState?.viewBackgroundColor === 'string' ? appState.viewBackgroundColor : '#ffffff'
  const all = readFiles(files)
  const used = new Map(shown.flatMap((element) => (element.type === 'image' && all.has(element.fileId ?? '') ? [[element.fileId as string, all.get(element.fileId!)!]] : [])))
  const pictures = new Map<string, string>() // by the address in the drawing: the one to use in its place
  if (format === 'png') {
    for (const [id, file] of used) {
      const address = await readable(file)
      if (address) pictures.set(file.dataURL, address)
      else used.delete(id)
    }
  }
  shown = shown.map((element) => (element.type === 'image' && !used.has(element.fileId ?? '') ? greyBox(element) as typeof element : element))
  const made = await exportScene({
    type: 'svg',
    data: { elements: shown as readonly NonDeletedExcalidrawElement[], files: Object.fromEntries(used) },
    config: { padding: room, theme: dark ? 'dark' : 'light', canvasBackgroundColor: transparent ? false : background, skipInliningFonts: true, environment: { document, loadFonts: async () => {} } },
  })
  const missing = missingCharacters(shown)
  const answer = (data: string, width: number, height: number) => ({ data, width, height, ...(missing && { missing }) })
  const [width, height] = ['width', 'height'].map((name) => parseFloat(made.getAttribute(name)!)) as [number, number]
  if (format === 'svg') return answer(writeSvg(made, width, height), width, height)

  const by = Math.min(scale, maxSize / Math.max(width, height), longestSide / Math.max(width, height), Math.sqrt(mostPixels / (width * height)))
  const size = [width, height].map((side) => Math.max(1, Math.round(side * by))) as [number, number]
  return answer((await svgToPng(writeSvg(made, ...size, pictures))).toString('base64'), ...size)
}
