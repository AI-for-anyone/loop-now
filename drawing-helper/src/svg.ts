// Writes the picture the editor made as SVG anew, so that it stands for itself: letters as outlines, plain ids, and nothing that is
// asked for elsewhere, runs or leads somewhere.
import { drawLine } from './fonts.ts'

// The tags a picture is made of, by their names in lower case. A link keeps what is in it. Everything else is left out.
const tags: Record<string, string> = { svg: 'svg', g: 'g', a: 'g', defs: 'defs', symbol: 'symbol', use: 'use', image: 'image', mask: 'mask', clippath: 'clipPath', path: 'path', rect: 'rect', circle: 'circle', ellipse: 'ellipse', line: 'line', polygon: 'polygon', polyline: 'polyline' }
const attributes = new Set('x y x1 y1 x2 y2 cx cy r rx ry d points width height viewBox preserveAspectRatio transform fill fill-rule fill-opacity stroke stroke-width stroke-opacity stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit opacity clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits filter'.split(' '))

const escape = (text: string) => text.replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`).replace(/[\0-\x08\x0b\x0c\x0e-\x1f]/g, '')
const short = (value: number) => String(Math.round(value * 1000) / 1000)

// Its size is given; what the drawing says of its own is in the viewBox. `replaced` has other addresses for pictures in it.
export function writeSvg(root: Element, width: number, height: number, replaced = new Map<string, string>()): string {
  const ids = new Map<string, string>()
  const find = (element: Element) => {
    if (element.id && !ids.has(element.id)) ids.set(element.id, `i${ids.size}`)
    for (const child of element.children) find(child)
  }
  find(root)

  // A picture file is a symbol that is as large as its use says, in percent. Not every program understands that: here it has a size of
  // its own, and each use says how much larger it is.
  const pictures = new Set<string>()
  const pictureSize = 100

  const outlines = new Map<string, { id: string; path: string }>()

  function writeText(element: Element): string {
    const value = (name: string) => element.getAttribute(name) ?? ''
    const { width, glyphs } = drawLine(element.textContent ?? '', `${parseFloat(value('font-size')) || 20}px ${value('font-family')}`)
    const start = (parseFloat(value('x')) || 0) - { middle: width / 2, end: width }[value('text-anchor')]! || 0
    let written = ''
    for (const { key, x, y, scaleX, scaleY, outline } of glyphs) {
      let known = outlines.get(key)
      if (!known) outlines.set(key, (known = { id: `g${outlines.size}`, path: outline }))
      if (known.path) written += `<use href="#${known.id}" transform="translate(${short(start + x)} ${short((parseFloat(value('y')) || 0) - y)}) scale(${scaleX.toPrecision(5)} ${(-scaleY).toPrecision(5)})"/>`
    }
    return written && `<g${writeAttributes(element, ['fill', 'fill-opacity', 'opacity', 'transform'])}>${written}</g>`
  }

  function writeAttributes(element: Element, only?: string[]): string {
    let written = ''
    for (const { name, value } of element.attributes) {
      if (only && !only.includes(name)) continue
      const used = /^url\(["']?#(.*?)["']?\)$/s.exec(value)?.[1]
      if (name === 'id') written += ` id="${ids.get(value)}"`
      else if (name === 'href' || name === 'xlink:href') {
        const target = value.startsWith('#') ? ids.has(value.slice(1)) && `#${ids.get(value.slice(1))}` : value.startsWith('data:image/') && (replaced.get(value) ?? value)
        if (target && element.tagName.toLowerCase() !== 'a') written += ` href="${escape(target)}"`
      } else if (used !== undefined) written += ids.has(used) ? ` ${name}="url(#${ids.get(used)})"` : ''
      else if (attributes.has(name)) written += ` ${name}="${escape(value)}"`
    }
    return written
  }

  function write(element: Element): string {
    const name = element.tagName.toLowerCase()
    if (name === 'text') return writeText(element)
    const picture = name === 'symbol' && element.children.length === 1 ? element.children[0]! : null
    if (picture?.getAttribute('width') === '100%') {
      pictures.add(element.id)
      return `<image id="${ids.get(element.id)}" width="${pictureSize}" height="${pictureSize}"${writeAttributes(picture, ['href', 'preserveAspectRatio'])}/>`
    }
    const used = name === 'use' ? (element.getAttribute('href') ?? '').slice(1) : ''
    if (pictures.has(used)) {
      const scale = ['width', 'height'].map((side) => parseFloat(element.getAttribute(side)!) / pictureSize)
      return `<use href="#${ids.get(used)}" transform="${escape(element.getAttribute('transform') ?? '')} scale(${scale.join(' ')})"${writeAttributes(element, ['opacity', 'filter', 'clip-path', 'mask'])}/>`
    }
    const tag = tags[name]
    if (!tag) return ''
    const inside = Array.from(element.children, write).join('')
    const own = writeAttributes(element)
    return inside ? `<${tag}${own}>${inside}</${tag}>` : tag === 'g' || tag === 'defs' ? '' : `<${tag}${own}/>`
  }

  const inside = Array.from(root.children, write).join('')
  const letters = Array.from(outlines.values(), ({ id, path }) => path && `<path id="${id}" d="${path}"/>`).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" preserveAspectRatio="none"${writeAttributes(root, ['viewBox'])}>${letters && `<defs>${letters}</defs>`}${inside}</svg>`
}
