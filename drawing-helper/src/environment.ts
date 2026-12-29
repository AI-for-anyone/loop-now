// What the editor's code looks for in a browser, as far as drawing without a window needs it. Imported before the editor's packages: some
// of them look at the window while they load.
import { parseHTML } from 'linkedom'
import tinycolor from 'tinycolor2'
import { widthOf } from './fonts.ts'

const page = parseHTML('<!doctype html><html><head></head><body></body></html>') as unknown as Record<string, unknown>
export const document = page.document as Document

function define(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}

// A canvas that only measures texts and names colours. Nothing here draws on one: pictures are made of the SVG.
class Canvas {
  getContext() {
    let colour = '#000000'
    return {
      font: '10px sans-serif',
      measureText(this: { font: string }, text: string) {
        return { width: widthOf(text, this.font) }
      },
      get fillStyle() {
        return colour
      },
      set fillStyle(value: string) {
        const read = tinycolor(value)
        if (read.isValid()) colour = read.getAlpha() === 1 ? read.toHexString() : read.toRgbString()
      },
    }
  }
}

const createElement = document.createElement.bind(document)
document.createElement = ((name: string) => (name === 'canvas' ? new Canvas() : createElement(name))) as typeof document.createElement

class ImageData {
  data: Uint8ClampedArray
  width: number
  height: number
  constructor(data: Uint8ClampedArray, width: number, height: number) {
    this.data = data
    this.width = width
    this.height = height
  }
}

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}

define('window', globalThis)
define('self', globalThis)
define('document', document)
define('OffscreenCanvas', Canvas)
define('devicePixelRatio', 1)
define('location', new URL('http://localhost/'))
define('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
define('ResizeObserver', Observer)
define('FontFace', class {})
define('ImageData', ImageData)
define('requestAnimationFrame', (then: () => void) => setTimeout(then, 0))
define('cancelAnimationFrame', clearTimeout)
for (const name of ['addEventListener', 'removeEventListener']) define(name, () => {})
for (const name of ['Element', 'HTMLElement', 'SVGElement', 'Node', 'DocumentFragment', 'DOMParser', 'XMLSerializer', 'MutationObserver', 'HTMLCanvasElement', 'HTMLImageElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLDivElement', 'HTMLIFrameElement', 'HTMLVideoElement', 'KeyboardEvent', 'ShadowRoot']) define(name, page[name] ?? class {})

// The packages' own messages are for a developer's console; standard output is for the answers.
console.log = console.info = console.debug = console.warn = console.error
