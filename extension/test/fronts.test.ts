import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Fronts, NO_WINDOW, Openings } from '../src/fronts.ts'

test('the tab shown before a new tab is the one in front when it came, whether or not its activation was seen yet', () => {
  const f = new Fronts()
  assert.equal(f.shownBefore(1, 30), undefined, 'a window never seen')
  f.seen(1, 10)
  assert.equal(f.shownBefore(1, 30), 10, 'the new tab not reported in front yet')
  f.activated(1, 30)
  assert.equal(f.shownBefore(1, 30), 10, 'the new tab already reported in front')
  // The person switches tabs themselves: the latest one counts.
  f.activated(1, 11)
  assert.equal(f.shownBefore(1, 31), 11)
  // Seeing the same tab again keeps the one before.
  f.seen(1, 11)
  f.activated(1, 31)
  assert.equal(f.shownBefore(1, 31), 11)
})

test('the window focused before a new window took the focus; none when Chrome was not the front app', () => {
  const f = new Fronts()
  assert.equal(f.focusedBefore(9), undefined, 'never seen')
  f.focused(2)
  assert.equal(f.focusedBefore(9), 2, 'the new window not reported focused yet')
  f.focused(9)
  assert.equal(f.focusedBefore(9), 2, 'already reported focused')
  f.focused(NO_WINDOW)
  f.focused(8)
  assert.equal(f.focusedBefore(8), NO_WINDOW)
})

test('a tab or window opened goes with the Agent tab that just said its page opens one, once', () => {
  const o = new Openings(3000)
  o.opening(5, 1000)
  o.opening(6, 1500)
  assert.equal(o.take(2000), 5)
  assert.equal(o.take(2000), 6)
  assert.equal(o.take(2000), undefined)
  o.opening(5, 1000)
  assert.equal(o.take(4001), undefined, 'too long ago: not that one')
})
