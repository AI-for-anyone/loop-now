import { afterEach, describe, expect, it } from 'vitest'
import { SENTINEL, TouchInput } from './touch-input'

function setup() {
  const field = document.createElement('textarea')
  document.body.append(field)
  const sent: string[] = []
  const pasted: string[] = []
  const shown: string[] = []
  let app = false
  const input = new TouchInput(field, {
    text: (data) => sent.push(data),
    raw: (data) => sent.push(data),
    paste: (text) => pasted.push(text),
    applicationCursor: () => app,
    composing: (text) => {
      if (text !== (shown.at(-1) ?? '')) shown.push(text)
    },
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
  return { field, input, sent, pasted, shown, type, compose, key, setApp: (on: boolean) => (app = on) }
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

  it('sends nothing while the keyboard composes, then what it commits', () => {
    const t = setup()
    t.type(`${SENTINEL}vim `)
    // Gboard Pinyin with inline composing: the letters are in the field until a character is picked (the order of the
    // events as Chrome for Android fires them: the committed text arrives before compositionend).
    t.compose('start')
    for (const letters of ['z', 'zh', 'zho', 'zhon', 'zhong']) t.type(`${SENTINEL}vim ${letters}`)
    expect(t.sent).toEqual(['vim '])
    expect(t.shown).toEqual(['z', 'zh', 'zho', 'zhon', 'zhong'])
    t.type(`${SENTINEL}vim 中`) // check-english: zh (Pinyin commits a Chinese character)
    expect(t.sent).toEqual(['vim '])
    t.compose('end')
    expect(t.sent).toEqual(['vim ', '中']) // check-english: zh (as above)
    expect(t.shown.at(-1)).toBe('')
  })

  it('sends nothing for a composition the keyboard drops', () => {
    const t = setup()
    t.compose('start')
    t.type(`${SENTINEL}ni`)
    t.type(`${SENTINEL}n`)
    t.type(SENTINEL)
    t.compose('end')
    expect(t.sent).toEqual([])
    expect(t.shown).toEqual(['ni', 'n', ''])
  })

  it('sends a word the keyboard corrects as it commits it as the same edits', () => {
    const t = setup()
    t.type(`${SENTINEL}teh`)
    t.compose('start')
    t.type(`${SENTINEL}the`)
    t.compose('end')
    expect(t.sent).toEqual(['teh', '\x7f\x7f', 'he'])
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
    expect(t.sent.at(-1)).toBe('y'.repeat(300))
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
