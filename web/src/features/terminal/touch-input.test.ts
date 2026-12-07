import { afterEach, describe, expect, it } from 'vitest'
import { SENTINEL, TouchInput } from './touch-input'

function setup() {
  const field = document.createElement('textarea')
  document.body.append(field)
  const sent: string[] = []
  const pasted: string[] = []
  let app = false
  const input = new TouchInput(field, {
    text: (data) => sent.push(data),
    raw: (data) => sent.push(data),
    paste: (text) => pasted.push(text),
    applicationCursor: () => app,
  })
  // What the keyboard does: put text in the field, then the browser fires input.
  const type = (value: string) => {
    field.value = value
    field.dispatchEvent(new Event('input'))
  }
  const compose = (phase: 'start' | 'end') => field.dispatchEvent(new CompositionEvent(phase === 'start' ? 'compositionstart' : 'compositionend'))
  const key = (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, cancelable: true, ...init })
    field.dispatchEvent(event)
    return event.defaultPrevented
  }
  return { field, input, sent, pasted, type, compose, key, setApp: (on: boolean) => (app = on) }
}

afterEach(() => document.body.replaceChildren())

describe('typing on a touch screen keyboard', () => {
  it('sends each character, even when several arrive in one change', () => {
    const t = setup()
    expect(t.field.value).toBe(SENTINEL)
    t.type(`${SENTINEL}e`)
    t.type(`${SENTINEL}ech`)
    // Quick keys whose changes come together lose nothing.
    t.type(`${SENTINEL}echo abcd`)
    t.type(`${SENTINEL}echo abcdefg`)
    expect(t.sent.join('')).toBe('echo abcdefg')
  })

  it('follows a word being composed and a correction as the same edits', () => {
    const t = setup()
    t.compose('start')
    t.type(`${SENTINEL}t`)
    t.type(`${SENTINEL}te`)
    t.type(`${SENTINEL}teh`)
    // The keyboard corrects the word when it commits it.
    t.type(`${SENTINEL}the`)
    t.compose('end')
    t.type(`${SENTINEL}the `)
    expect(t.sent).toEqual(['t', 'e', 'h', '\x7f\x7f', 'he', ' '])
  })

  it('sends Enter as a carriage return and starts the field over', () => {
    const t = setup()
    t.type(`${SENTINEL}ls`)
    t.type(`${SENTINEL}ls\n`)
    expect(t.sent.join('')).toBe('ls\r')
    expect(t.field.value).toBe(SENTINEL)
    t.type(`${SENTINEL}p`)
    expect(t.sent.at(-1)).toBe('p')
  })

  it('sends a backspace with nothing typed, and keeps working after', () => {
    const t = setup()
    t.type('')
    expect(t.sent).toEqual(['\x7f'])
    expect(t.field.value).toBe(SENTINEL)
    t.type('')
    t.type(`${SENTINEL}a`)
    t.type(SENTINEL)
    expect(t.sent).toEqual(['\x7f', '\x7f', 'a', '\x7f'])
  })

  it('does not start over in the middle of a composed word', () => {
    const t = setup()
    t.type(`${SENTINEL}${'x'.repeat(300)}`)
    expect(t.field.value).toBe(SENTINEL)
    t.compose('start')
    t.type(`${SENTINEL}${'y'.repeat(300)}`)
    expect(t.field.value).toBe(`${SENTINEL}${'y'.repeat(300)}`)
    t.compose('end')
    expect(t.field.value).toBe(SENTINEL)
  })

  it('keeps characters made of two units whole', () => {
    const t = setup()
    t.type(`${SENTINEL}😀`)
    t.type(SENTINEL)
    expect(t.sent).toEqual(['😀', '\x7f'])
  })

  it('passes a paste on whole and keeps it out of the field', () => {
    const t = setup()
    const paste = new Event('paste', { cancelable: true }) as ClipboardEvent
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'line one\nline two' } })
    t.field.dispatchEvent(paste)
    expect(paste.defaultPrevented).toBe(true)
    expect(t.pasted).toEqual(['line one\nline two'])
    expect(t.sent).toEqual([])
  })

  it('sends the keys of a hardware keyboard that do not edit text', () => {
    const t = setup()
    expect(t.key('ArrowUp')).toBe(true)
    t.setApp(true)
    expect(t.key('ArrowLeft')).toBe(true)
    expect(t.key('Escape')).toBe(true)
    expect(t.key('Tab')).toBe(true)
    expect(t.key('c', { ctrlKey: true })).toBe(true)
    expect(t.key('b', { altKey: true })).toBe(true)
    // Letters, and keys while composing, are left to the field.
    expect(t.key('a')).toBe(false)
    expect(t.key('ArrowUp', { isComposing: true })).toBe(false)
    expect(t.sent).toEqual(['\x1b[A', '\x1bOD', '\x1b', '\t', '\x03', '\x1bb'])
  })

  it('stops listening once disposed', () => {
    const t = setup()
    t.input.dispose()
    t.type(`${SENTINEL}x`)
    expect(t.sent).toEqual([])
  })
})
