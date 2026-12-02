import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { soon } from '../src/soon.ts'

test('a burst of changes is sent once, a quiet moment after the last', (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  t.after(() => mock.timers.reset())
  let sent = 0
  const changed = soon(() => sent++, 200, 1000)
  changed()
  mock.timers.tick(150)
  changed()
  mock.timers.tick(150)
  assert.equal(sent, 0)
  mock.timers.tick(50)
  assert.equal(sent, 1)
  mock.timers.tick(1000)
  assert.equal(sent, 1)
})

test('changes that never stop (a title updated every 25 ms) are still sent at least once a second', (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  t.after(() => mock.timers.reset())
  let sent = 0
  const changed = soon(() => sent++, 200, 1000)
  for (let i = 0; i < 120; i++) {
    changed()
    mock.timers.tick(25)
  }
  assert.equal(sent, 3) // 3 s of changes: sent at 1 s, 2 s and 3 s
  mock.timers.tick(1000)
  assert.equal(sent, 3)
})
