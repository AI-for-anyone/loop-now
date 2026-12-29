import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { Helper, type Json } from './helper.ts'
import { difference, type Picture, readPng } from './png.ts'

let helper: Helper
before(() => void (helper = new Helper()))
after(() => helper.close())

const drawing = (name: string): Json => JSON.parse(readFileSync(join(import.meta.dirname, 'drawings', `${name}.excalidraw`), 'utf8'))
const draw = async (add: Json[]) => (await helper.ask({ do: 'add', elements: [], add })).changed
const svg = async (request: Json): Promise<string> => (await helper.ask({ do: 'picture', format: 'svg', ...request })).data
async function png(request: Json): Promise<Picture> {
  const { data, width, height } = await helper.ask({ do: 'picture', format: 'png', ...request })
  const picture = readPng(Buffer.from(data, 'base64'))
  assert.deepEqual([picture.width, picture.height], [width, height])
  return picture
}

// The editor's own pictures (npm run ask-editor), made in Chrome on a Mac. In ours the letters have slightly other edges, and Chinese in
// the plain and the code font is handwritten: the editor takes it from the system there. `other` are the places that look different:
// emoji, of which we have plain signs or empty boxes, and the small sign in the grey box of a missing picture.
describe('the picture of a drawing is the one the editor makes', () => {
  const pictures = join(import.meta.dirname, 'editor')
  const other: Record<string, { x: [number, number]; y: [number, number] }> = { texts: { x: [0, 820], y: [192, 228] }, pictures: { x: [408, 480], y: [216, 288] } }
  for (const file of readdirSync(pictures).filter((name) => name.endsWith('.png'))) {
    const [name, theme] = file.replace('.png', '').split('-') as [string, string]
    it(`${name}, ${theme}`, async () => {
      const wanted = readPng(readFileSync(join(pictures, file)))
      const { elements, appState, files } = drawing(name)
      const { data, width, height } = await helper.ask({ do: 'picture', format: 'png', elements, appState, files, dark: theme === 'dark', maxSize: 1000 })
      const known = other[name]
      const apart = difference(readPng(Buffer.from(data, 'base64')), wanted).filter(({ x, y }) => !(known && x >= known.x[0] && x < known.x[1] && y >= known.y[0] && y < known.y[1]))
      const ours = join(tmpdir(), 'loop-now-drawing-helper', file)
      mkdirSync(join(ours, '..'), { recursive: true })
      writeFileSync(ours, Buffer.from(data, 'base64'))
      assert.deepEqual([width, height], [wanted.width, wanted.height])
      if (process.env.SHOW) console.log(file, JSON.stringify(apart.slice(0, 6)))
      // Signs like ✓ and ★ come from another font than on a Mac, so they are a little heavier or lighter.
      assert.ok(apart[0]!.apart <= (name === 'texts' ? 50 : 35), `not the same picture: ${JSON.stringify(apart.slice(0, 5))}; ours is ${ours}`)
    })
  }
})

describe('an SVG picture', () => {
  it('needs nothing from elsewhere and does nothing: no fonts, no text, no links, no scripts', async () => {
    const { elements, appState, files } = drawing('flow')
    const linked = elements.map((element: Json) => ({ ...element, link: 'https://example.com/a?b=1&c=2' }))
    const picture = await svg({ elements: linked, appState, files })
    assert.match(picture, /^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
    assert.doesNotMatch(picture, /<(text|style|script|foreignObject|iframe|a)[\s>]|@font-face|javascript:|\son\w+=/i)
    const addresses = [...picture.matchAll(/(?:href|src)="([^"]*)"|url\(([^)]*)\)/g)].map((found) => found[1] ?? found[2])
    assert.deepEqual(addresses.filter((address) => !/^["']?(#|&quot;#|data:image\/)/.test(address!)), [])
  })

  it('keeps ids apart that an Agent or a person can have given', async () => {
    const id = 'my box) "1" & <2>'
    const elements = await draw([{ type: 'rectangle', id, x: 0, y: 0, width: 200, height: 100, label: 'in the frame' }, { type: 'arrow', id: 'to it (1)', x: 0, y: 160, points: [[0, 0], [300, 0]], label: 'labelled' }, { type: 'frame', id: 'a frame) no', x: -20, y: -20, width: 120, height: 60, children: [id] }])
    const picture = await svg({ elements })
    const ids = [...picture.matchAll(/ id="([^"]*)"/g)].map((found) => found[1]!)
    assert.ok(ids.length > 0 && ids.every((one) => /^[\w-]+$/.test(one)), JSON.stringify(ids))
    for (const [, used] of picture.matchAll(/url\(['"]?#([^)'"]*)/g)) assert.ok(ids.includes(used!), used)
    const cut = await png({ elements })
    const colour = cut.at(24 + 20 + 160, 24 + 20 + 60)
    assert.deepEqual(colour, [255, 255, 255, 255], 'what is outside of the frame is cut off')
  })

  it('is small: a letter that comes often is in it once', async () => {
    const elements = await draw([{ type: 'text', id: 'long', x: 0, y: 0, text: 'the same few letters '.repeat(200) }])
    assert.ok((await svg({ elements })).length < 400_000)
  })
})

describe('pictures in the drawing', () => {
  const image = (box: Json, id: string, more: Json) => ({ ...box, id, type: 'image', status: 'saved', scale: [1, 1], crop: null, roundness: null, ...more })
  const file = (type: string, content: string) => ({ mimeType: type, dataURL: `data:${type};base64,${Buffer.from(content).toString('base64')}`, created: 1 })
  const box = async () => (await draw([{ type: 'rectangle', id: 'box', x: 0, y: 0, width: 100, height: 100 }]))[0]

  it('has the data of each in it once', async () => {
    const { elements, files } = drawing('pictures')
    const { dataURL } = files.png
    const shown = elements.filter((element: Json) => element.fileId === 'png' && !element.crop)
    const twice = [...shown, ...shown.map((element: Json) => ({ ...element, id: 'again', x: 400, y: 300 }))]
    assert.equal((await svg({ elements: twice, files })).split(dataURL).length - 1, 1)
  })

  it('has a grey box where one is missing or of a kind that cannot be shown', async () => {
    const elements = [image(await box(), 'gone', { fileId: 'gone' }), image(await box(), 'odd', { x: 200, fileId: 'odd' })]
    const files = { odd: { ...file('image/avif', 'x'), id: 'odd' } }
    const picture = await png({ elements, files })
    for (const x of [74, 274]) assert.ok(picture.at(x, 74).slice(0, 3).every((value) => value > 220 && value < 240), `${picture.at(x, 74)}`)
  })

  it('draws the words of an SVG in it', async () => {
    const words = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text x="0" y="90" font-size="120" font-family="sans-serif" font-weight="bold">M</text></svg>'
    const elements = [image(await box(), 'words', { fileId: 'words' })]
    const picture = await png({ elements, files: { words: { ...file('image/svg+xml', words), id: 'words' } } })
    let dark = 0
    for (let x = 24; x < 124; x++) if (picture.at(x, 74)[0] < 100) dark++
    assert.ok(dark > 10, `${dark} dark pixels`)
  })
})

describe('what of the drawing', () => {
  it('only the elements asked for, with their labels', async () => {
    const elements = await draw([{ type: 'rectangle', id: 'a', x: 0, y: 0, width: 300, height: 100, label: 'one' }, { type: 'rectangle', id: 'b', x: 2000, y: 0, width: 100, height: 100 }])
    const all = await helper.ask({ do: 'picture', format: 'svg', elements })
    const one = await helper.ask({ do: 'picture', format: 'svg', elements, ids: ['a'] })
    assert.deepEqual([all.width, one.width, one.height], [2148, 348, 148])
    assert.notEqual(one.data, (await helper.ask({ do: 'picture', format: 'svg', elements: elements.filter((element: Json) => element.type !== 'text'), ids: ['a'] })).data)
  })

  it('a frame asked for comes with what is in it', async () => {
    const { elements } = drawing('flow')
    assert.equal((await svg({ elements, ids: ['f'] })).length, (await svg({ elements })).length)
  })

  it('says which of the elements asked for are not there', async () => {
    assert.match(await helper.refusal({ do: 'picture', format: 'png', elements: await draw([{ type: 'rectangle', id: 'a', x: 0, y: 0 }]), ids: ['a', 'nobody'] }), /no element.*"nobody"/)
  })

  it('an empty drawing is an empty picture', async () => {
    const { width, height } = await png({ elements: [] })
    assert.ok(width === height && width > 0)
  })

  it('names the characters it could not draw', async () => {
    const elements = await draw([{ type: 'text', x: 0, y: 0, text: 'ok 😀' }])
    assert.deepEqual((await helper.ask({ do: 'picture', format: 'svg', elements })).missing, ['😀'])
  })

  it('leaves out an element that is broken and draws the rest', async () => {
    const [good] = await draw([{ type: 'rectangle', id: 'good', x: 0, y: 0, width: 100, height: 100 }])
    const broken = [null, 5, {}, { type: 'rectangle' }, { ...good, id: 'nan', x: null }, { ...good, id: 'far', width: 1e300 }, { ...good, id: 'odd', type: 'spaceship' }, { ...good, id: 'pointless', type: 'arrow', points: 'no' }, { ...good, id: 'untold', type: 'text' }]
    const { width, height } = await png({ elements: [good, ...broken] })
    assert.ok(width >= 148 && width < 1000 && height >= 148 && height < 1000, `${width}x${height}`)
  })
})

describe('how it looks', () => {
  const square = { type: 'rectangle', id: 'a', x: 0, y: 0, width: 100, height: 100, backgroundColor: '#ffc9c9', strokeColor: '#1e1e1e' }
  it('has the background of the drawing, or none', async () => {
    const elements = await draw([square])
    assert.deepEqual((await png({ elements, appState: { viewBackgroundColor: '#ff0000' } })).at(2, 2), [255, 0, 0, 255])
    assert.deepEqual((await png({ elements })).at(2, 2), [255, 255, 255, 255])
    assert.equal((await png({ elements, transparent: true })).at(2, 2)[3], 0)
    assert.equal((await png({ elements, transparent: true })).at(74, 74)[3], 255)
  })

  it('is dark when asked, as the editor in the dark theme', async () => {
    const elements = await draw([square])
    const { data } = await helper.ask({ do: 'picture', format: 'png', elements, dark: true })
    const corner = readPng(Buffer.from(data, 'base64')).at(2, 2)
    assert.ok(corner.slice(0, 3).every((value) => value < 40), `${corner}`)
  })
})

describe('its size', () => {
  it('is that of the drawing, twice as much, or no more than told', async () => {
    const elements = await draw([{ type: 'rectangle', id: 'a', x: 0, y: 0, width: 1952, height: 952 }])
    const size = async (more: Json) => { const { width, height } = await png({ elements, ...more }); return [width, height] }
    assert.deepEqual(await size({}), [2000, 1000])
    assert.deepEqual(await size({ scale: 2 }), [4000, 2000])
    assert.deepEqual(await size({ maxSize: 500 }), [500, 250])
    assert.deepEqual(await size({ maxSize: 5000 }), [2000, 1000])
  })

  it('has an end for a drawing without one', async () => {
    const elements = await draw([{ type: 'rectangle', id: 'a', x: -900_000, y: -900_000, width: 10, height: 10 }, { type: 'rectangle', id: 'b', x: 900_000, y: 900_000, width: 10, height: 10 }])
    const { width, height } = await png({ elements, scale: 2 })
    assert.ok(width <= 8192 && width * height <= 26_000_000, `${width}x${height}`)
  })
})

describe('large drawings', () => {
  it('draws 1,000 shapes with words in a moment, and 10,000 in time', async () => {
    const shapes = (count: number) => Array.from({ length: count }, (_, i) => ({ type: ['rectangle', 'ellipse', 'diamond'][i % 3], id: `s${i}`, x: (i % 100) * 160, y: Math.floor(i / 100) * 120, width: 120, height: 80, label: `Shape ${i}` }))
    for (const [count, seconds] of [[1000, 4], [10_000, 20]] as const) {
      const elements = await draw(shapes(count))
      const start = Date.now()
      await png({ elements, maxSize: 1400 })
      assert.ok(Date.now() - start < seconds * 1000, `${count} shapes took ${Date.now() - start} ms`)
    }
  })
})
