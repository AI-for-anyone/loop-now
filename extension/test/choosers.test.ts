import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Choosers, chooserNote } from '../src/choosers.ts'

test('a chooser opened after an action began is that action’s, told once', async () => {
  const c = new Choosers()
  c.opened(5, { backendNodeId: 14, multiple: false, at: 100, ref: Promise.resolve('e9') })
  assert.equal(c.take(5, 150), undefined, 'one from before the action is not its')
  const got = c.take(5, 100)
  assert.equal(got?.backendNodeId, 14)
  assert.equal(c.take(5, 100), undefined, 'told once')
  assert.equal(c.untold(5), undefined)
})

test('a chooser nobody was told about yet is told with the next result on its tab', () => {
  const c = new Choosers()
  c.opened(5, { multiple: true, at: 100 })
  assert.equal(c.untold(6), undefined)
  assert.equal(c.untold(5)?.multiple, true)
  assert.equal(c.untold(5), undefined)
})

test('waiting for a chooser ends when one opens, or after the time given', async () => {
  const c = new Choosers()
  const waiting = c.wait(5, 0, 2000)
  setTimeout(() => c.opened(5, { backendNodeId: 3, multiple: false, at: 1 }), 10)
  assert.equal((await waiting)?.backendNodeId, 3)
  assert.equal(c.untold(5), undefined, 'the waiter took it')
  const start = Date.now()
  assert.equal(await c.wait(5, 0, 50), undefined)
  assert.ok(Date.now() - start >= 45)
  assert.equal(await c.wait(5, 0, 0), undefined)
})

test('forgetting a tab drops its chooser and ends its waits', async () => {
  const c = new Choosers()
  c.opened(5, { multiple: false, at: 1 })
  const waiting = c.wait(7, 0, 5000)
  c.forget(5)
  c.forget(7)
  assert.equal(c.untold(5), undefined)
  assert.equal(await waiting, undefined)
})

test('the note says what was asked and how to upload', async () => {
  const field = await chooserNote(3, { backendNodeId: 1, multiple: false, at: 0, ref: Promise.resolve('e12') }, { x: 10, y: 20 })
  assert.match(field, /asked for a file/)
  assert.match(field, /no system window opened/)
  assert.match(field, /takes one file/)
  assert.match(field, /upload_file with tabId 3, ref e12/)
  const several = await chooserNote(3, { backendNodeId: 1, multiple: true, at: 0, ref: Promise.resolve('e12') }, null)
  assert.match(several, /takes several files/)
  // In a frame of another site the field has no ref: the point that opens it does.
  const frame = await chooserNote(3, { backendNodeId: 1, multiple: false, at: 0, sessionId: 's1' }, { x: 10, y: 20 })
  assert.match(frame, /upload_file with tabId 3, x 10 and y 20/)
  // A page's own picker (showOpenFilePicker) has no field upload_file could fill.
  const picker = await chooserNote(3, { multiple: false, at: 0 }, { x: 10, y: 20 })
  assert.match(picker, /showOpenFilePicker/)
  assert.match(picker, /cannot fill/)
  assert.match(picker, /no system window opened/)
  // A ref that never comes is not waited for long.
  const slow = await chooserNote(3, { backendNodeId: 1, multiple: false, at: 0, ref: new Promise(() => undefined) }, null, 20)
  assert.match(slow, /upload_file with tabId 3/)
})
