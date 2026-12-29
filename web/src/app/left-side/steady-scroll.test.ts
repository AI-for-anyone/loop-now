import { describe, expect, it } from 'vitest'
import { steadyScroll } from './steady-scroll'

// The list starts at `top` and is scrolled by `scroll`, at most by `max`.
describe('The list stands still while the block above it changes', () => {
  it('scrolls by as much as its top moved down or up', () => {
    expect(steadyScroll({ top: 100, scroll: 300 }, { top: 260, scroll: 300, max: 900 })).toBe(460)
    expect(steadyScroll({ top: 260, scroll: 460 }, { top: 100, scroll: 460, max: 740 })).toBe(300)
  })

  it('at the very top its rows move with it', () => {
    expect(steadyScroll({ top: 100, scroll: 0 }, { top: 260, scroll: 0, max: 900 })).toBe(0)
  })

  it('never scrolls above its start', () => {
    expect(steadyScroll({ top: 260, scroll: 40 }, { top: 100, scroll: 40, max: 740 })).toBe(0)
  })

  it('does nothing while its top stays', () => {
    expect(steadyScroll({ top: 100, scroll: 300 }, { top: 100, scroll: 420, max: 900 })).toBe(420)
  })

  // A list that got taller has less to scroll: the browser has already moved it back to its new end.
  it('counts what the browser took off at the end only once', () => {
    expect(steadyScroll({ top: 260, scroll: 900 }, { top: 100, scroll: 740, max: 740 })).toBe(740)
    expect(steadyScroll({ top: 260, scroll: 860 }, { top: 100, scroll: 740, max: 740 })).toBe(700)
  })
})
