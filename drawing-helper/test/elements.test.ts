import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { alive, byId, Helper, type Json, labelOf } from './helper.ts'

let helper: Helper
before(() => void (helper = new Helper()))
after(() => helper.close())

// The drawing after a change: what was there, with what changed in its place.
async function change(elements: Json[], request: Json): Promise<Json[]> {
  const { changed } = await helper.ask({ elements, ...request })
  return [...byId([...elements, ...changed]).values()]
}

const flow = [
  { type: 'rectangle', id: 'ask', x: 0, y: 0, label: 'A person writes a message', backgroundColor: '#fff3bf' },
  { type: 'diamond', id: 'kind', x: 400, y: 0, label: 'Is it work?' },
  { type: 'arrow', id: 'to', start: 'ask', end: 'kind', label: 'then' },
]

describe('add', () => {
  it('makes a shape without a size as large as its label, which is wrapped', async () => {
    const elements = await change([], { do: 'add', add: flow })
    const ask = byId(elements).get('ask')
    const label = labelOf(elements, 'ask')
    assert.equal(label.originalText, 'A person writes a message')
    assert.ok(label.width <= ask.width - 10 && label.height <= ask.height - 10, `${label.width}x${label.height} in ${ask.width}x${ask.height}`)
    assert.ok(ask.width < 320, `${ask.width}`)
  })

  it('attaches an arrow to what it connects, from outline to outline', async () => {
    const elements = await change([], { do: 'add', add: flow })
    const [ask, kind, to] = ['ask', 'kind', 'to'].map((id) => byId(elements).get(id))
    assert.deepEqual([to.startBinding.elementId, to.endBinding.elementId], ['ask', 'kind'])
    assert.ok(to.x >= ask.x + ask.width - 1 && to.x + to.width <= kind.x + kind.width / 2)
    for (const shape of [ask, kind]) assert.ok(shape.boundElements.some((bound: Json) => bound.id === 'to'))
  })

  it('answers with the ids in the order given and the bounds of the whole drawing', async () => {
    const first = await helper.ask({ do: 'add', elements: [], add: [{ type: 'rectangle', id: 'a', x: 100, y: 50, width: 200, height: 100 }] })
    assert.deepEqual(first.ids, ['a'])
    assert.deepEqual(first.bounds, { x: 100, y: 50, width: 200, height: 100 })
    const second = await helper.ask({ do: 'add', elements: first.changed, add: [{ type: 'ellipse', x: -20, y: 0, width: 10, height: 10 }, { type: 'text', id: 'b', x: 0, y: 0, text: 'x' }] })
    assert.equal(second.ids.length, 2)
    assert.equal(second.ids[1], 'b')
    assert.deepEqual(second.bounds, { x: -20, y: 0, width: 320, height: 150 })
    assert.equal(second.changed.length, 2, 'only what changed')
  })

  it('puts new elements above what is there, or below it', async () => {
    const order = (elements: Json[]) => alive(elements).sort((a, b) => (a.index < b.index ? -1 : 1)).map((element) => element.id)
    const shape = (id: string) => ({ type: 'rectangle', id, x: 0, y: 0, width: 10, height: 10 })
    let elements = await change([], { do: 'add', add: [shape('a'), shape('b')] })
    elements = await change(elements, { do: 'add', add: [shape('top')] })
    elements = await change(elements, { do: 'add', add: [shape('under1'), shape('under2')], layer: 'bottom' })
    assert.deepEqual(order(elements), ['under1', 'under2', 'a', 'b', 'top'])
  })

  it('makes a frame around its children, and arrows between them belong to it', async () => {
    const elements = await change([], { do: 'add', add: [...flow, { type: 'frame', id: 'frame', name: 'One talk', children: ['ask', 'kind'] }] })
    const map = byId(elements)
    for (const id of ['ask', 'kind', 'to']) assert.equal(map.get(id).frameId, 'frame', id)
    assert.equal(labelOf(elements, 'ask').frameId, 'frame')
    assert.equal(map.get('frame').name, 'One talk')
    assert.ok(map.get('frame').x < 0 && map.get('frame').x + map.get('frame').width > 400)
  })

  it('draws lines, texts in the three fonts, sticky notes and arrows with right angles', async () => {
    const elements = await change([], { do: 'add', add: [
      { type: 'line', id: 'line', x: 10, y: 20, points: [[0, 0], [50, 10], [90, 0]] },
      { type: 'text', id: 'code', x: 0, y: 100, text: 'a = 1', fontFamily: 'code', fontSize: 16 },
      { type: 'stickynote', id: 'note', x: 300, y: 0, width: 200, height: 160, label: 'Remember this' },
      { type: 'rectangle', id: 'box', x: 700, y: 300, width: 100, height: 60 },
      { type: 'arrow', id: 'bent', start: 'note', end: 'box', elbowed: true, startArrowhead: 'circle', endArrowhead: 'none' },
    ] })
    const map = byId(elements)
    assert.deepEqual([map.get('line').x, map.get('line').y, map.get('line').points.length, map.get('line').width], [10, 20, 3, 90])
    assert.deepEqual([map.get('code').fontFamily, map.get('code').fontSize], [8, 16])
    assert.equal(map.get('note').type, 'stickynote')
    assert.equal(map.get('bent').elbowed, true)
    assert.deepEqual([map.get('bent').startArrowhead, map.get('bent').endArrowhead], ['circle', null])
  })

  it('takes the words of a shape as text and those of a text as label', async () => {
    const elements = await change([], { do: 'add', add: [{ type: 'rectangle', id: 'shape', x: 0, y: 0, text: 'one' }, { type: 'text', id: 'text', x: 0, y: 200, label: 'two' }] })
    assert.equal(labelOf(elements, 'shape').text, 'one')
    assert.equal(byId(elements).get('text').text, 'two')
    const after = await change(elements, { do: 'update', updates: [{ id: 'shape', text: 'three' }, { id: 'text', label: 'four' }] })
    assert.deepEqual([labelOf(after, 'shape').text, byId(after).get('text').text], ['three', 'four'])
  })

  it('says of an element without an id which it is', async () => {
    assert.match(await helper.refusal({ do: 'add', elements: [], add: [{ type: 'text', x: 0, y: 0, text: 'fine' }, { type: 'rectangle', x: 0 }] }), /element 2 \(rectangle\) needs "x" and "y"/i)
  })

  it('uses the id of a deleted element again, newer than the deleted one', async () => {
    let elements = await change([], { do: 'add', add: flow })
    elements = await change(elements, { do: 'remove', ids: ['ask'] })
    const deleted = byId(elements).get('ask')
    elements = await change(elements, { do: 'add', add: [{ type: 'ellipse', id: 'ask', x: 0, y: 0, width: 50, height: 50 }] })
    const again = byId(elements).get('ask')
    assert.equal(again.isDeleted, false)
    assert.equal(again.type, 'ellipse')
    assert.ok(again.version > deleted.version)
  })

  it('says in words what cannot be drawn, and draws nothing of it', async () => {
    const there = await change([], { do: 'add', add: flow })
    const say = (add: Json[]) => helper.refusal({ do: 'add', elements: there, add })
    assert.match(await say([{ type: 'rectangle', id: 'ask', x: 0, y: 0 }]), /already.*"ask".*update_elements/)
    assert.match(await say([{ type: 'rectangle', id: 'n', x: 0, y: 0 }, { type: 'ellipse', id: 'n', x: 0, y: 0 }]), /two.*"n"/i)
    assert.match(await say([{ type: 'arrow', id: 'n', start: 'ask', end: 'nobody' }]), /no element.*"nobody"/)
    assert.match(await say([{ type: 'arrow', id: 'n', start: 'ask' }]), /"n".*"start" and "end"/)
    assert.match(await say([{ type: 'arrow', id: 'n', start: 'ask', end: 'ask' }]), /same element/)
    assert.match(await say([{ type: 'arrow', id: 'n', start: 'to', end: 'ask' }]), /cannot be attached to "to"/)
    assert.match(await say([{ type: 'text', id: 'n', x: 0, y: 0 }]), /"n" needs "text"/)
    assert.match(await say([{ type: 'rectangle', id: 'n', x: 0 }]), /"n" needs "x" and "y"/)
    assert.match(await say([{ type: 'line', id: 'n', x: 0, y: 0 }]), /"n" needs "points"/)
    assert.match(await say([{ type: 'frame', id: 'n' }]), /"n" needs "children"/)
    assert.match(await say([{ type: 'line', id: 'n', x: 0, y: 0, points: [[0, 0], [9, 9]], label: 'x' }]), /"n".*cannot have a label/)
    assert.match(await say([{ type: 'frame', id: 'n', children: ['ask'], label: 'x' }]), /"n".*cannot have a label.*"name"/)
    assert.match(await say([{ type: 'frame', id: 'm', children: ['ask'] }, { type: 'frame', id: 'n', children: ['m'] }]), /frame cannot be inside a frame/)
  })
})

describe('update', () => {
  it('moves the label and the arrows with a shape', async () => {
    const before = await change([], { do: 'add', add: flow })
    const after = await change(before, { do: 'update', updates: [{ id: 'kind', x: 400, y: 500 }] })
    const label = (elements: Json[]) => labelOf(elements, 'kind')
    assert.ok(Math.abs(label(after).y - label(before).y - 500) < 1)
    const arrow = byId(after).get('to')
    assert.ok(arrow.y + arrow.height > 400, `the arrow ends at ${arrow.y + arrow.height}`)
    assert.equal(arrow.endBinding.elementId, 'kind')
  })

  it('changes a label, adds one where there was none and takes it away', async () => {
    let elements = await change([], { do: 'add', add: [...flow, { type: 'rectangle', id: 'plain', x: 0, y: 300, width: 200, height: 80 }] })
    elements = await change(elements, { do: 'update', updates: [{ id: 'ask', label: 'Now a much longer label that needs more lines than it did before' }, { id: 'plain', label: 'New' }, { id: 'to', label: '' }] })
    const label = labelOf(elements, 'ask')
    assert.match(label.originalText, /^Now a much longer/)
    assert.ok(label.height <= byId(elements).get('ask').height)
    assert.equal(labelOf(elements, 'plain').text, 'New')
    assert.equal(labelOf(elements, 'to'), undefined)
  })

  it('writes a new text as the editor writes a pasted one: tabs as spaces, one kind of line end', async () => {
    const written = 'if ok {\n        return 1\n}'
    let elements = await change([], { do: 'add', add: [{ type: 'text', id: 'code', x: 0, y: 0, text: 'a' }, { type: 'rectangle', id: 'box', x: 300, y: 0, width: 400, height: 200, label: 'a' }] })
    elements = await change(elements, { do: 'update', updates: ['code', 'box'].map((id) => ({ id, text: 'if ok {\r\n\treturn 1\r}' })) })
    for (const text of [byId(elements).get('code'), labelOf(elements, 'box')]) assert.deepEqual([text.text, text.originalText], [written, written])
  })

  it('changes a text and keeps where it is aligned to', async () => {
    let elements = await change([], { do: 'add', add: [{ type: 'text', id: 'right', x: 100, y: 0, text: 'abc', textAlign: 'right' }] })
    const edge = byId(elements).get('right').x + byId(elements).get('right').width
    elements = await change(elements, { do: 'update', updates: [{ id: 'right', text: 'abc and more' }] })
    const text = byId(elements).get('right')
    assert.ok(Math.abs(text.x + text.width - edge) < 0.01)
  })

  it('connects an arrow to something else, and lets it go with "" or null', async () => {
    let elements = await change([], { do: 'add', add: [...flow, { type: 'rectangle', id: 'other', x: 0, y: 400, width: 100, height: 60 }] })
    elements = await change(elements, { do: 'update', updates: [{ id: 'to', end: 'other' }] })
    assert.equal(byId(elements).get('to').endBinding.elementId, 'other')
    assert.ok(!byId(elements).get('kind').boundElements?.some((bound: Json) => bound.id === 'to'))
    elements = await change(elements, { do: 'update', updates: [{ id: 'to', end: '' }] })
    assert.equal(byId(elements).get('to').endBinding, null)
    elements = await change(elements, { do: 'update', updates: [{ id: 'to', start: null }] })
    assert.equal(byId(elements).get('to').startBinding, null)
  })

  it('moves what is in a frame with the frame', async () => {
    let elements = await change([], { do: 'add', add: [...flow, { type: 'frame', id: 'frame', children: ['ask', 'kind'] }] })
    const before = byId(elements)
    elements = await change(elements, { do: 'update', updates: [{ id: 'frame', x: before.get('frame').x + 1000, name: 'Moved' }] })
    assert.equal(byId(elements).get('ask').x, 1000)
    assert.equal(byId(elements).get('frame').name, 'Moved')
  })

  it('says in words which element is not there or cannot have a label', async () => {
    const elements = await change([], { do: 'add', add: [{ type: 'line', id: 'line', x: 0, y: 0, points: [[0, 0], [9, 9]] }] })
    assert.match(await helper.refusal({ do: 'update', elements, updates: [{ id: 'nobody', x: 1 }] }), /no element.*"nobody"/)
    assert.match(await helper.refusal({ do: 'update', elements, updates: [{ id: 'line', label: 'x' }] }), /"line".*cannot have a label/)
    assert.match(await helper.refusal({ do: 'update', elements, updates: [{ id: 'line', start: 'x' }] }), /"line".*no arrow/)
  })
})

describe('remove', () => {
  it('deletes elements with their labels and frees the arrows', async () => {
    const before = await change([], { do: 'add', add: flow })
    const { changed, ids, bounds } = await helper.ask({ do: 'remove', elements: before, ids: ['kind'] })
    assert.deepEqual([...ids].sort(), ['kind', labelOf(before, 'kind').id].sort())
    assert.equal(byId(changed).get('to').endBinding, null)
    assert.ok(bounds.width < 600)
  })

  it('empties the drawing', async () => {
    const before = await change([], { do: 'add', add: flow })
    const { changed, bounds } = await helper.ask({ do: 'remove', elements: before, all: true })
    assert.deepEqual(alive(changed), [])
    assert.equal(changed.length, before.length)
    assert.equal(bounds, null)
  })

  it('says which element is not there', async () => {
    assert.match(await helper.refusal({ do: 'remove', elements: [], ids: ['x'] }), /no element.*"x"/)
  })
})

// Who merges takes the higher version, and the editor's undo takes two states with the same versionNonce for one.
describe('the state of a changed element', () => {
  it('is newer than the one before, with a versionNonce of its own', async () => {
    const inFrame = { type: 'frame', id: 'frame', children: ['ask', 'kind'] }
    const drawing = await change([], { do: 'add', add: [...flow, inFrame] })
    const requests = [
      { do: 'add', add: [{ type: 'rectangle', id: 'new', x: 0, y: 900 }, { type: 'arrow', start: 'ask', end: 'new' }] },
      { do: 'add', add: [{ type: 'frame', id: 'outer', children: ['ask'] }], layer: 'bottom' },
      { do: 'update', updates: [{ id: 'ask', x: 50, y: 300, label: 'Longer than it was before, by far' }] },
      { do: 'update', updates: [{ id: 'to', end: '', label: '' }] },
      { do: 'update', updates: [{ id: 'frame', x: -100 }, { id: 'kind', strokeColor: '#e03131', opacity: 40 }] },
      { do: 'remove', ids: ['ask'] },
      { do: 'remove', all: true },
    ]
    for (const request of requests) {
      const { changed } = await helper.ask({ elements: drawing, ...request })
      const was = byId(drawing)
      const again = changed.filter((element: Json) => was.has(element.id))
      assert.ok(again.length > 0, JSON.stringify(request))
      for (const element of again) {
        const { version, versionNonce } = was.get(element.id)
        assert.ok(element.version > version && element.versionNonce !== versionNonce, `${element.id} after ${JSON.stringify(request)}: ${version} ${versionNonce} → ${element.version} ${element.versionNonce}`)
      }
    }
  })
})

describe('elements that are none', () => {
  it('leaves them out and works with the others', async () => {
    const good = await change([], { do: 'add', add: flow })
    const elements = [1, null, 'x', {}, { id: 'a' }, { type: 'spaceship', id: 'b', x: 0, y: 0 }, { ...good[0], id: 'odd', x: 'left', width: null, points: 5, groupIds: 'g', boundElements: { a: 1 } }, ...good]
    const { elements: described } = await helper.ask({ do: 'describe', elements })
    assert.ok(described.some((element: Json) => element.id === 'to'))
    assert.ok((await helper.ask({ do: 'picture', format: 'svg', elements })).data.includes('<path'))
    assert.equal((await helper.ask({ do: 'update', elements, updates: [{ id: 'ask', x: 5 }] })).ids.length, 1)
  })

  it('refuses a list that is none', async () => {
    assert.match(await helper.refusal({ do: 'describe', elements: 'x' }), /elements/)
  })
})
