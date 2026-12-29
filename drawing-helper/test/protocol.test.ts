import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { after, before, describe, it } from 'node:test'
import { Helper } from './helper.ts'

describe('the lines in and out', () => {
  let helper: Helper
  before(() => void (helper = new Helper()))
  after(() => helper.close())

  it('answers every request with its id, in the order they came', async () => {
    const square = { type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }
    const ids = [7, 'eight', 9]
    const done = helper.lines.length + ids.length
    for (const id of ids) helper.write(`${JSON.stringify({ id, do: 'add', elements: [], add: [square] })}\n`)
    while (helper.lines.length < done) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(helper.lines.slice(-3).map((line) => [JSON.parse(line).id, JSON.parse(line).ok]), ids.map((id) => [id, true]))
  })

  it('goes on after a line that is no request', async () => {
    const wrong = (line: string) => new Promise<{ ok: boolean; error: string }>((resolve) => {
      const at = helper.lines.length
      helper.write(`${line}\n`)
      const look = setInterval(() => {
        if (helper.lines.length > at) resolve((clearInterval(look), JSON.parse(helper.lines[at]!)))
      }, 5)
    })
    assert.match((await wrong('{"id": 1, "do": ')).error, /JSON/)
    assert.match((await wrong('[]')).error, /unknown request/i)
    assert.match((await wrong('{"id": 1, "do": "constructor"}')).error, /unknown request/i)
    assert.deepEqual((await helper.ask({ do: 'describe', elements: [] })).elements, [])
  })

  it('takes a request of many megabytes', async () => {
    const files = { big: { id: 'big', mimeType: 'image/png', dataURL: `data:image/png;base64,${'A'.repeat(12 << 20)}`, created: 1 } }
    assert.equal((await helper.ask({ do: 'picture', format: 'svg', elements: [], files })).width, 48)
  })

  it('takes a text with every kind of line break in it', async () => {
    const text = 'a\u2028b\u2029c\rd'
    const { changed } = await helper.ask({ do: 'add', elements: [], add: [{ type: 'rectangle', id: 'a', x: 0, y: 0, link: text }] })
    assert.equal(changed[0].link, text)
  })

  it('takes a line that comes in pieces, cut inside a character', async () => {
    const line = Buffer.from(`${JSON.stringify({ id: 'cut', do: 'add', elements: [], add: [{ type: 'text', id: 'cut', x: 0, y: 0, text: '画' }] })}\n`) // check-english: zh (a character of three bytes)
    const at = line.indexOf(Buffer.from('画')) + 1 // check-english: zh (the same character)
    const lines = helper.lines.length
    helper.process.stdin!.write(line.subarray(0, at))
    await new Promise((resolve) => setTimeout(resolve, 50))
    helper.process.stdin!.write(line.subarray(at))
    while (helper.lines.length === lines) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(JSON.parse(helper.lines.at(-1)!).result.changed[0].text, '画') // check-english: zh (the same character)
  })
})

describe('its end', () => {
  it('ends by itself when its standard input is closed', async () => {
    const helper = new Helper()
    await helper.ask({ do: 'add', elements: [], add: [{ type: 'rectangle', x: 0, y: 0, label: 'a' }] })
    assert.equal(await helper.close(), 0)
    assert.equal(helper.stderr, '')
  })

  it('keeps little memory when nothing is asked, and rather ends than keep much', async (test) => {
    const helper = new Helper()
    test.after(() => helper.process.kill())
    const add = Array.from({ length: 5000 }, (_, i) => ({ type: 'rectangle', id: `s${i}`, x: (i % 70) * 160, y: Math.floor(i / 70) * 120, width: 120, height: 80, label: `Step ${i}` }))
    const { changed } = await helper.ask({ do: 'add', elements: [], add })
    await helper.ask({ do: 'picture', format: 'png', scale: 2, elements: changed })
    const memory = () => (process.platform === 'win32' ? 0 : Number(execFileSync('ps', ['-o', 'rss=', '-p', String(helper.process.pid)])) / 1024)
    let took = 0
    while (helper.process.exitCode === null && (took = memory()) > 300) await new Promise((resolve) => setTimeout(resolve, 100))
    assert.ok(helper.process.exitCode === 0 || took <= 300)
  })

  it('says so when it is not given the fonts', async () => {
    const helper = new Helper([])
    assert.equal(await helper.close(), 2)
    assert.match(helper.stderr, /--fonts/)
  })
})
