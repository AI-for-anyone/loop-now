import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keyEvents, parseKey } from '../src/keys.ts'

test('named keys type what they type', () => {
  assert.deepEqual(parseKey('Enter', false), { key: 'Enter', code: 'Enter', keyCode: 13, modifiers: 0, text: '\r', commands: [] })
  assert.equal(parseKey('tab', false).key, 'Tab')
  assert.equal(parseKey('PageDown', false).keyCode, 34)
  assert.equal(parseKey('F5', false).code, 'F5')
  assert.equal(parseKey('Space', false).text, ' ')
})

test('characters and modifiers', () => {
  const a = parseKey('a', false)
  assert.equal(a.code, 'KeyA')
  assert.equal(a.keyCode, 65)
  assert.equal(a.text, 'a')
  assert.equal(parseKey('Shift+a', false).text, 'A')
  const ctrl = parseKey('Control+a', false)
  assert.equal(ctrl.modifiers, 2)
  assert.equal(ctrl.text, '', 'a shortcut types nothing')
  assert.equal(parseKey('Ctrl+Shift+Tab', false).modifiers, 10)
  assert.equal(parseKey('7', false).code, 'Digit7')
  assert.equal(parseKey('Control++', false).key, '+')
})

test('editing shortcuts get their command on a Mac only', () => {
  assert.deepEqual(parseKey('Meta+a', true).commands, ['selectAll'])
  assert.deepEqual(parseKey('Meta+Shift+z', true).commands, ['redo'])
  assert.deepEqual(parseKey('Meta+a', false).commands, [])
  assert.deepEqual(parseKey('Meta+Enter', true).commands, [])
})

test('unknown keys and modifiers are refused', () => {
  assert.throws(() => parseKey('Hyper+a', false), /not a modifier/)
  assert.throws(() => parseKey('Launchpad', false), /not a key name/)
  assert.throws(() => parseKey('', false), /No key/)
})

test('the events press and release', () => {
  const [down, up] = keyEvents(parseKey('Enter', false))
  assert.equal(down.type, 'keyDown')
  assert.equal(down.text, '\r')
  assert.equal(up.type, 'keyUp')
  const [raw] = keyEvents(parseKey('Meta+a', true))
  assert.equal(raw.type, 'rawKeyDown')
  assert.deepEqual(raw.commands, ['selectAll'])
})
