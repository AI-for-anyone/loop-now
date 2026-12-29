// check-english: zh (texts in the scripts the drawing fonts hold)
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { Helper, type Json } from './helper.ts'

// What the editor itself measured in Chrome on a Mac, at 20 px, for each of its fonts: { hand: { text: width } }.
// npm run ask-editor writes it.
const measured: Record<string, Record<string, number>> = JSON.parse(readFileSync(join(import.meta.dirname, 'editor', 'widths.json'), 'utf8'))

let helper: Helper
before(() => void (helper = new Helper()))
after(() => helper.close())

const write = async (texts: string[], more: Json = {}) => helper.ask({ do: 'add', elements: [], add: texts.map((text) => ({ type: 'text', x: 0, y: 0, text, ...more })) })

describe('the width of a text', () => {
  for (const [fontFamily, texts] of Object.entries(measured)) {
    it(`is what the editor measures, in the font "${fontFamily}"`, async () => {
      const { changed } = await write(Object.keys(texts), { fontFamily })
      const wrong = changed.filter((element: Json) => Math.abs(element.width - texts[element.originalText]!) > 0.01)
      assert.deepEqual(wrong.map((element: Json) => [element.originalText, element.width, texts[element.originalText]]), [])
      assert.equal(changed.length, Object.keys(texts).length)
    })
  }
})

describe('characters no font here has', () => {
  it('are named in the answer, each once', async () => {
    const { missing } = await write(['ok 😀 and 😀', 'A 👩‍👩‍👧 family', 'สวัสดี', 'fine'])
    assert.deepEqual(missing.slice(0, 2), ['😀', '👩‍👩‍👧'])
    assert.ok(missing.includes('ส') || missing.some((part: string) => part.startsWith('ส')))
  })

  it('are not in the answer when there are none: arrows, signs and marks are drawn', async () => {
    const { missing } = await write(['第一步 → 第二步', '← ↑ ↓ ↔ ⇒ ⟶', '✓ ✔ ✗ ✘ ✅ ❌ ☑ ☐', '≤ ≥ ≠ ≈ ∞ ∑ √ ∈', '┌─┬─┐│└', '★ ● ■ ▲ ① ⚠️ ⚙️', 'x² H₂O ½ ™ €', 'a\u00a0b\u200bc']) // check-english: zh (an arrow between Chinese words)
    assert.equal(missing, undefined)
  })

  it('are only looked for in what was changed', async () => {
    const { changed } = await write(['😀'])
    const next = await helper.ask({ do: 'add', elements: changed, add: [{ type: 'rectangle', x: 0, y: 90, label: 'plain' }] })
    assert.equal(next.missing, undefined)
  })
})
