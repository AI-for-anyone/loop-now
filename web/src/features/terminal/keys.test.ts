import { describe, expect, it } from 'vitest'
import { applyModifiers, arrowSequence, withCtrl } from './keys'

describe('terminal keys', () => {
  it('turns Ctrl with a character into its control code', () => {
    expect(withCtrl('c')).toBe('\x03')
    expect(withCtrl('C')).toBe('\x03')
    expect(withCtrl('[')).toBe('\x1b')
    expect(withCtrl(' ')).toBe('\x00')
    expect(withCtrl('?')).toBe('\x7f')
    expect(withCtrl('1')).toBe('1')
  })

  it('sends arrows for normal and application cursor keys, with Alt in front', () => {
    expect(arrowSequence('up', false)).toBe('\x1b[A')
    expect(arrowSequence('left', true)).toBe('\x1bOD')
    expect(arrowSequence('right', false, true)).toBe('\x1b\x1b[C')
  })

  it('applies the sticky modifiers to the next key typed only', () => {
    expect(applyModifiers('x', { ctrl: false, alt: false })).toEqual({ data: 'x', used: false })
    expect(applyModifiers('d', { ctrl: true, alt: false })).toEqual({ data: '\x04', used: true })
    expect(applyModifiers('b', { ctrl: false, alt: true })).toEqual({ data: '\x1bb', used: true })
    expect(applyModifiers('c', { ctrl: true, alt: true })).toEqual({ data: '\x1b\x03', used: true })
    // A pasted or multi-character input stays as it is, with Alt still in front.
    expect(applyModifiers('ls', { ctrl: true, alt: false })).toEqual({ data: 'ls', used: true })
  })
})
