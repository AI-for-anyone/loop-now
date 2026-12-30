import type { Cut } from './cut'

// A picture the person put in, drawn once: animated ones stand still, a photo lies the way it was taken, and a drawing (SVG) has a size.
export interface Picture {
  canvas: HTMLCanvasElement
  ratio: number
  transparent: boolean
  // The ground it needs to be seen on both a dark and a light page.
  ground: Ground
}
export type Ground = 'none' | 'white' | 'black'
export const GROUNDS: Record<Ground, string | null> = { none: null, white: '#FFFFFF', black: '#17181B' }

// The side of the avatar that is sent. The picture itself is kept 8 times as large, so that it is sharp at the most it can be enlarged.
export const AVATAR_SIDE = 256
const LONGEST = 2048

const plain = (length: string | null) => {
  const number = /^\s*(\d*\.?\d+)(px)?\s*$/.exec(length ?? '')
  return number && Number(number[1]) > 0 ? Number(number[1]) : null
}

// An SVG often has no size, or one that means nothing outside a page (1em): it gets one, in the proportions of its own width and height or
// of its viewBox. Null when it is no SVG.
export function sizedSvg(text: string): string | null {
  const svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement
  if (svg.localName !== 'svg') return null
  const box = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const [boxWidth, boxHeight] = box.length === 4 && box[2] > 0 && box[3] > 0 ? [box[2], box[3]] : [null, null]
  const width = plain(svg.getAttribute('width'))
  const height = plain(svg.getAttribute('height'))
  const [w, h] = width && height ? [width, height] : boxWidth && boxHeight ? [boxWidth, boxHeight] : [width ?? 300, height ?? 150]
  if (!boxWidth) svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
  const scale = LONGEST / Math.max(w, h)
  svg.setAttribute('width', String(w * scale))
  svg.setAttribute('height', String(h * scale))
  // A size in its style would win over these.
  svg.style.removeProperty('width')
  svg.style.removeProperty('height')
  return new XMLSerializer().serializeToString(svg)
}

async function addressOf(blob: Blob): Promise<string> {
  const head = await blob.slice(0, 1024).text()
  if (blob.type.startsWith('image/svg') || /^\uFEFF?\s*<(\?xml|!--|!doctype svg|svg)/i.test(head)) {
    const svg = sizedSvg(await blob.text())
    if (svg) return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  }
  return URL.createObjectURL(blob)
}

// What there is to see, on a small copy: whether parts are transparent, and whether the rest is nearly all very dark or very light.
export function lookAt(pixels: Uint8ClampedArray): { transparent: boolean; ground: Ground } {
  let clear = 0, seen = 0, dark = 0, light = 0
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 250) clear++
    if (pixels[i + 3] < 128) continue
    seen++
    const brightness = (0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 255
    if (brightness < 0.22) dark++
    else if (brightness > 0.86) light++
  }
  const transparent = clear > pixels.length / 4 / 500
  const nearlyAll = seen * 0.92
  return { transparent, ground: !transparent || seen === 0 ? 'none' : dark >= nearlyAll ? 'white' : light >= nearlyAll ? 'black' : 'none' }
}

function draw(source: CanvasImageSource, width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('no canvas')
  context.imageSmoothingQuality = 'high'
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  return { canvas, context }
}

// Reads a picture; fails when the browser cannot show it.
export async function readPicture(blob: Blob): Promise<Picture> {
  const src = await addressOf(blob)
  try {
    const image = new Image()
    image.src = src
    await image.decode()
    const { naturalWidth: w, naturalHeight: h } = image
    if (!w || !h) throw new Error('no size')
    const scale = Math.min(1, LONGEST / Math.max(w, h))
    const { canvas } = draw(image, w * scale, h * scale)
    const small = Math.min(1, 256 / Math.max(w, h))
    const sample = draw(canvas, w * small, h * small)
    return { canvas, ratio: w / h, ...lookAt(sample.context.getImageData(0, 0, sample.canvas.width, sample.canvas.height).data) }
  } finally {
    if (src.startsWith('blob:')) URL.revokeObjectURL(src)
  }
}

// Draws what the square shows onto a square canvas.
export function drawCut(target: HTMLCanvasElement, picture: Picture, cut: Cut, ground: Ground) {
  const context = target.getContext('2d')
  if (!context) return
  const side = target.width
  context.clearRect(0, 0, side, side)
  const paint = GROUNDS[ground]
  if (paint) {
    context.fillStyle = paint
    context.fillRect(0, 0, side, side)
  }
  context.imageSmoothingQuality = 'high'
  context.drawImage(picture.canvas, cut.x * side, cut.y * side, cut.width * side, (cut.width / picture.ratio) * side)
}

export function cutPicture(picture: Picture, cut: Cut, ground: Ground): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = AVATAR_SIDE
  drawCut(canvas, picture, cut, ground)
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no picture'))), 'image/png'))
}
