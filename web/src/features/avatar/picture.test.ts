import { describe, expect, it } from 'vitest'
import { lookAt, sizedSvg } from './picture'

const sizeOf = (svg: string | null) => {
  const root = new DOMParser().parseFromString(svg ?? '', 'image/svg+xml').documentElement
  return [Number(root.getAttribute('width')), Number(root.getAttribute('height')), root.getAttribute('viewBox')]
}
const svg = (attributes: string) => sizedSvg(`<svg xmlns="http://www.w3.org/2000/svg" ${attributes}><path d="M0 0h1v1z"/></svg>`)

describe('the size of an SVG', () => {
  it('comes from its viewBox when it has none or one in em or %', () => {
    for (const attributes of ['viewBox="0 0 200 50"', 'viewBox="0 0 200 50" width="1em" height="1em"', 'viewBox="0,0,200,50" width="100%"', 'viewBox="0 0 200 50" style="width:1em;height:1em"'])
      expect(sizeOf(svg(attributes))).toEqual([2048, 512, expect.any(String)])
  })

  it('is its own when it is in pixels, and all of it is drawn', () => {
    expect(sizeOf(svg('width="100" height="200px"'))).toEqual([1024, 2048, '0 0 100 200'])
    expect(sizeOf(svg('width="100" height="50" viewBox="0 0 10 10"'))).toEqual([2048, 1024, '0 0 10 10'])
  })

  it('is no SVG when it is a page or broken', () => {
    expect(sizedSvg('<html><body>404</body></html>')).toBeNull()
    expect(sizedSvg('<svg')).toBeNull()
  })
})

describe('the ground a picture needs', () => {
  const pixels = (...parts: [count: number, ...rgba: number[]][]) => new Uint8ClampedArray(parts.flatMap(([count, ...rgba]) => Array.from({ length: count }, () => rgba).flat()))

  it.each([
    ['black on transparent stands on white', pixels([700, 0, 0, 0, 0], [300, 10, 10, 10, 255]), true, 'white'],
    ['white on transparent stands on black', pixels([700, 0, 0, 0, 0], [300, 255, 255, 255, 255]), true, 'black'],
    ['a color needs none', pixels([700, 0, 0, 0, 0], [300, 77, 107, 254, 255]), true, 'none'],
    ['black with a good part in color needs none', pixels([700, 0, 0, 0, 0], [200, 0, 0, 0, 255], [100, 255, 80, 0, 255]), true, 'none'],
    ['a photo of the night has its own', pixels([1000, 5, 5, 5, 255]), false, 'none'],
  ])('%s', (_, data, transparent, ground) => {
    expect(lookAt(data)).toEqual({ transparent, ground })
  })
})
