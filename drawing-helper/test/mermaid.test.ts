// check-english: zh (Chinese labels: they are measured with another font than the editor's own when something goes wrong)
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { diagrams, kinds } from './diagrams.ts'
import { alive, Helper, type Json } from './helper.ts'

let helper: Helper
before(() => void (helper = new Helper()))
after(() => helper.close())

const draw = (mermaid: string, more: Json = {}) => helper.ask({ do: 'mermaid', elements: [], mermaid, ...more })
const texts = (elements: Json[]) => alive(elements).filter((element) => element.type === 'text')
const count = (elements: Json[], type: string) => alive(elements).filter((element) => element.type === type).length

// What the editor itself makes of each, in Chrome on a Mac: [type, x, y, width, height, stroke, fill, text] of every element. npm run ask-editor writes it.
const wanted: Record<string, unknown[][]> = JSON.parse(readFileSync(join(import.meta.dirname, 'editor', 'mermaid.json'), 'utf8'))

describe('mermaid', () => {
  for (const [kind, [definition, text]] of Object.entries(kinds)) {
    it(`makes shapes of a ${kind} diagram`, async () => {
      const { changed, ids, files } = await draw(definition)
      assert.ok(texts(changed).some((element) => element.originalText.includes(text)), JSON.stringify(texts(changed).map((element) => element.originalText)))
      assert.equal(count(changed, 'image'), 0)
      assert.equal(files, undefined)
      assert.deepEqual(new Set(ids), new Set(changed.map((element: Json) => element.id)))
    })
  }

  for (const [name, definition] of Object.entries(diagrams)) {
    it(`draws the same as the editor: ${name}`, async () => {
      const { changed } = await draw(definition, { x: 0, y: 0 })
      const elements = changed.map(({ type, x, y, width, height, strokeColor, backgroundColor, text }: Json) => [type, x, y, width, height, strokeColor, backgroundColor, ...(text === undefined ? [] : [text])])
      const looks = ([type, , , , , ...look]: unknown[]) => [type, ...look]
      assert.deepEqual(elements.map(looks), wanted[name]!.map(looks))
      elements.forEach((element: unknown[], at: number) => {
        for (const side of [1, 2, 3, 4]) assert.ok(Math.abs((element[side] as number) - (wanted[name]![at]![side] as number)) < 0.5, `${JSON.stringify(element)} is ${JSON.stringify(wanted[name]![at])} in the editor`)
      })
    })
  }

  it('puts it at the right of what is there, or where it is told', async () => {
    const elements = (await helper.ask({ do: 'add', elements: [], add: [{ type: 'rectangle', id: 'a', x: 0, y: 40, width: 300, height: 100 }] })).changed
    const left = (all: Json[]) => Math.min(...all.map((element) => element.x))
    const top = (all: Json[]) => Math.min(...all.map((element) => element.y))
    const { changed } = await draw(kinds.er![0], { elements })
    assert.ok(Math.abs(left(changed) - 400) < 1, `${left(changed)}`)
    assert.ok(Math.abs(top(changed) - 40) < 1, `${top(changed)}`)
    const placed = await draw(kinds.er![0], { elements, x: -500, y: 900 })
    assert.ok(Math.abs(left(placed.changed) + 500) < 1 && Math.abs(top(placed.changed) - 900) < 1)
  })

  it('says of a kind that would only be a picture which kinds work, and what else to do', async () => {
    for (const definition of ['pie title 占用\n "a" : 40\n "b" : 60', 'mindmap\n root((画板))\n  看\n  画', 'gitGraph\n commit\n branch a\n commit', 'journey\n title a\n section b\n c: 5: Me']) { // check-english: zh (Chinese labels)
      const said = await helper.refusal({ do: 'mermaid', elements: [], mermaid: definition })
      assert.match(said, /flowchart, sequence, class, ER, state, gantt, quadrant.*timeline/)
      assert.match(said, /add_elements/)
      assert.ok(said.includes(/^\w+/.exec(definition)![0]), said)
    }
  })

  it('says what is wrong with a definition', async () => {
    assert.match(await helper.refusal({ do: 'mermaid', elements: [], mermaid: 'flowchart LR\n A[ --> B' }), /Mermaid.*line 2/is)
    assert.match(await helper.refusal({ do: 'mermaid', elements: [], mermaid: 'draw me a cat' }), /Mermaid/)
    assert.match(await helper.refusal({ do: 'mermaid', elements: [], mermaid: 'flowchart LR' }), /empty/)
  })

  it('takes source inside a code fence', async () => {
    assert.ok((await draw('```mermaid\nflowchart LR\n A --> B\n```')).ids.length > 2)
  })
})
