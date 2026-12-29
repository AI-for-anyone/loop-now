import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { byId, Helper, type Json, labelOf } from './helper.ts'

let helper: Helper
let elements: Json[]
before(async () => {
  helper = new Helper()
  elements = (await helper.ask({ do: 'add', elements: [], add: [
    { type: 'rectangle', id: 'a', x: 0, y: 0, width: 200, height: 80, label: 'First', backgroundColor: '#a5d8ff', locked: true },
    { type: 'ellipse', id: 'b', x: 400, y: 0, width: 120, height: 80, groupIds: ['g'] },
    { type: 'arrow', id: 'ab', start: 'a', end: 'b', label: 'goes to' },
    { type: 'text', id: 't', x: 0, y: 200, text: 'A note\nof two lines', fontSize: 16, angle: 0.5 },
    { type: 'line', id: 'l', x: 0, y: 300, points: [[0, 0], [10.26, 20], [30, 0]] },
    { type: 'frame', id: 'f', name: 'Part', children: ['a'] },
  ] })).changed
})
after(() => helper.close())

describe('describe', () => {
  it('says what an Agent needs of each element, and nothing else', async () => {
    const said = byId((await helper.ask({ do: 'describe', elements })).elements)
    assert.deepEqual(said.get('a'), { id: 'a', type: 'rectangle', x: 0, y: 0, width: 200, height: 80, label: 'First', fontSize: 20, strokeColor: '#1e1e1e', backgroundColor: '#a5d8ff', frame: 'f', locked: true })
    assert.deepEqual(said.get('b'), { id: 'b', type: 'ellipse', x: 400, y: 0, width: 120, height: 80, strokeColor: '#1e1e1e', groupIds: ['g'] })
    assert.deepEqual([said.get('ab').start, said.get('ab').end, said.get('ab').label], ['a', 'b', 'goes to'])
    assert.equal(said.get('t').text, 'A note\nof two lines')
    assert.equal(said.get('t').angle, 0.5)
    assert.deepEqual(said.get('l').points, [[0, 0], [10.3, 20], [30, 0]])
    assert.equal(said.get('f').name, 'Part')
    assert.equal(said.size, 6, 'a label is said with its shape')
  })

  it('gives the bounds of the drawing, null when it is empty', async () => {
    const { bounds } = await helper.ask({ do: 'describe', elements })
    assert.ok(bounds.x <= -24 && bounds.width >= 544, JSON.stringify(bounds))
    assert.deepEqual(await helper.ask({ do: 'describe', elements: [] }), { elements: [], bounds: null })
  })

  it('leaves out what is deleted', async () => {
    const { changed } = await helper.ask({ do: 'remove', elements, ids: ['a'] })
    const now = [...byId([...elements, ...changed]).values()]
    assert.equal(byId((await helper.ask({ do: 'describe', elements: now })).elements).has('a'), false)
  })

  it('only says the elements asked for', async () => {
    const said = await helper.ask({ do: 'describe', elements, ids: ['b', 'a', 'gone'] })
    assert.deepEqual(said.elements.map((element: Json) => element.id), ['a', 'b'])
  })

  it('marks what is marked, a shape also for its label', async () => {
    const said = byId((await helper.ask({ do: 'describe', elements, marked: [labelOf(elements, 'a').id, 'l'] })).elements)
    assert.deepEqual([...said.values()].filter((element) => element.changed).map((element) => element.id).sort(), ['a', 'l'])
  })

  it('says which pictures and drawn strokes there are', async () => {
    const base = elements.find((element) => element.id === 'b')
    const stroke = { ...base, id: 'stroke', type: 'freedraw', points: Array.from({ length: 60 }, (_, i) => [i, i % 7]), pressures: [], simulatePressure: true }
    const image = { ...base, id: 'image', type: 'image', fileId: 'f1', status: 'saved', scale: [1, 1], crop: null }
    const said = byId((await helper.ask({ do: 'describe', elements: [stroke, image] })).elements)
    assert.equal(said.get('stroke').points, undefined, 'the points of a stroke are noise')
    assert.equal(said.get('image').type, 'image')
  })
})
