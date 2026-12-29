import { renderHook } from '@testing-library/react'
import { describe, expect, it, onTestFinished } from 'vitest'
import { steadyScroll, useSteadyScroll } from './steady-scroll'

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

// jsdom has no layout: the list's place and height are set by hand, and the observer is told by hand.
describe('A list that is hidden for a while', () => {
  function setup(top: number) {
    const original = globalThis.ResizeObserver
    let resized = () => {}
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) { resized = () => callback([], this) }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    onTestFinished(() => { globalThis.ResizeObserver = original })
    const list = document.createElement('div')
    const lay = (offsetTop: number, clientHeight: number) => {
      for (const [name, value] of Object.entries({ offsetTop, clientHeight, scrollHeight: clientHeight && 2000 })) Object.defineProperty(list, name, { configurable: true, value })
    }
    lay(top, 400)
    list.scrollTop = 300
    renderHook(() => useSteadyScroll({ current: list }, 0))
    return { list, resize: (offsetTop: number, clientHeight: number) => { lay(offsetTop, clientHeight); resized() } }
  }

  // A window made narrow and wide again: the left side is not displayed in between, and measures 0.
  it('is where it was when it is shown again', () => {
    const { list, resize } = setup(314)
    for (let i = 0; i < 3; i++) {
      resize(0, 0)
      resize(314, 400)
      expect(list.scrollTop).toBe(300)
    }
  })

  it('follows what changed above it meanwhile', () => {
    const { list, resize } = setup(314)
    resize(0, 0)
    resize(362, 352)
    expect(list.scrollTop).toBe(348)
  })
})
