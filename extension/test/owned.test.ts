import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Owned } from '../src/owned.ts'

const tab = (tabId: number, owner: string, agent: string, task?: number) => ({ tabId, owner, label: { agent, task }, openedAt: tabId, url: `https://example.com/${tabId}`, title: `T${tabId}` })

test('an instance uses only its own tabs, never another tab', () => {
  const o = Owned.from([tab(1, 'chat-a', 'leader'), tab(2, 'step-b', 'helper', 81)])
  assert.equal(o.check(1, 'chat-a').tabId, 1)
  assert.throws(() => o.check(2, 'chat-a'), /not one of your tabs/)
  assert.throws(() => o.check(3, 'chat-a'), /not one of your tabs/, 'a tab the person opened')
  assert.equal(o.check(2, undefined).owner, 'step-b', 'the person (no owner) can close any Agent tab')
})

test('a tab an Agent page opens belongs to the same owner', () => {
  const o = Owned.from([tab(1, 'chat-a', 'leader')])
  assert.equal(o.adopt(5, 1, 'https://example.com/popup', '', 99)?.owner, 'chat-a')
  assert.equal(o.adopt(6, 42, 'https://mail.example', '', 99), undefined, 'opened by the person\'s own tab')
  assert.equal(o.adopt(7, undefined, 'https://x', '', 99), undefined)
  assert.deepEqual(
    o.forServer().map((t) => [t.tabId, t.owner]),
    [
      [1, 'chat-a'],
      [5, 'chat-a'],
    ],
  )
})

test('updates and the Agent count of the badge', () => {
  const o = Owned.from([tab(1, 'chat-a', 'leader'), tab(2, 'step-a', 'leader', 81), tab(3, 'chat-b', 'helper')])
  assert.equal(o.agents(), 2)
  assert.equal(o.update(1, 'https://example.com/1', 'T1'), false)
  assert.equal(o.update(1, 'https://example.com/next', undefined), true)
  assert.equal(o.update(9, 'https://x', 'x'), false)
  assert.equal(o.remove(3), true)
  assert.equal(o.agents(), 1)
})

test('a tab the person handed over is told to the server as handed and given back, not closed', () => {
  const o = Owned.from([tab(1, 'chat-a', 'leader'), { ...tab(2, 'chat-a', 'leader'), handed: true }])
  assert.deepEqual(
    o.forServer().map((t) => [t.tabId, t.handed]),
    [
      [1, undefined],
      [2, true],
    ],
  )
  assert.equal(o.adopt(5, 2, 'https://mail.example/next', '', 99)?.handed, true, 'opened from a handed tab')
  assert.equal(o.adopt(6, 1, 'https://example.com/next', '', 99)?.handed, undefined)
  assert.deepEqual(o.split([1, 2, 5, 6, 42]), { close: [1, 6], release: [2, 5] })
})
