import { afterEach, describe, expect, it, vi } from 'vitest'
import { syncComposerHeight } from './composer-height'

function makeTextarea({
  scrollHeight,
  clientHeight = 0,
  style = {},
  wrapperHeight = '',
}: {
  scrollHeight: number | (() => number)
  clientHeight?: number | (() => number)
  style?: Partial<CSSStyleDeclaration>
  // Computed height of the element the textarea sits in ('' when it is not laid out, as in jsdom).
  wrapperHeight?: string
}) {
  const el = document.createElement('textarea')
  Object.defineProperty(el, 'scrollHeight', {
    configurable: true,
    get: () => (typeof scrollHeight === 'function' ? scrollHeight() : scrollHeight),
  })
  Object.defineProperty(el, 'clientHeight', {
    configurable: true,
    get: () => (typeof clientHeight === 'function' ? clientHeight() : clientHeight),
  })
  const textStyle = {
    boxSizing: 'border-box',
    borderTopWidth: '0px',
    borderBottomWidth: '0px',
    paddingTop: '0px',
    paddingBottom: '0px',
    minHeight: '0px',
    lineHeight: '',
    ...style,
  } as CSSStyleDeclaration
  vi.spyOn(window, 'getComputedStyle').mockImplementation(
    (target) => (target === el ? textStyle : { height: wrapperHeight }) as CSSStyleDeclaration,
  )
  return el
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('syncComposerHeight', () => {
  it('keeps overflow-y hidden when content fits below or at the cap, and switches to auto only when content exceeds the cap', () => {
    let scrollHeight = 55
    const el = makeTextarea({ scrollHeight: () => scrollHeight })

    expect(syncComposerHeight(el, 160)).toEqual({ height: 55, overflows: false })
    expect(el.style.height).toBe('55px')
    expect(el.style.overflowY).toBe('hidden')

    // At the exact cap there is still no overflow.
    scrollHeight = 160
    expect(syncComposerHeight(el, 160)).toEqual({ height: 160, overflows: false })
    expect(el.style.height).toBe('160px')
    expect(el.style.overflowY).toBe('hidden')

    // One pixel past the cap enables vertical scrolling and caps the box height.
    scrollHeight = 161
    expect(syncComposerHeight(el, 160)).toEqual({ height: 160, overflows: true })
    expect(el.style.height).toBe('160px')
    expect(el.style.overflowY).toBe('auto')

    // Shrinking back below the cap hides the scrollbar again.
    scrollHeight = 80
    expect(syncComposerHeight(el, 160)).toEqual({ height: 80, overflows: false })
    expect(el.style.height).toBe('80px')
    expect(el.style.overflowY).toBe('hidden')
  })

  it('rounds fractional line-height content upward so the set height is never shorter than the content', () => {
    // Mirrors Composer: 15.5px * 1.45 = 22.475px line-height, pt-2 (8px) + pb-0.5 (2px) = 10px.
    // 1 line = 32.475px (integer scrollHeight = 32), 3 lines = 77.425px (scrollHeight = 77), 5 lines = 122.375px (scrollHeight = 122).
    const cases = [
      { lines: 1, actual: 32.475, scrollHeight: 32, expected: 33 },
      { lines: 2, actual: 54.95, scrollHeight: 55, expected: 55 },
      { lines: 3, actual: 77.425, scrollHeight: 77, expected: 78 },
      { lines: 5, actual: 122.375, scrollHeight: 122, expected: 123 },
    ]
    for (const c of cases) {
      vi.restoreAllMocks()
      const el = makeTextarea({
        scrollHeight: c.scrollHeight,
        style: {
          paddingTop: '8px',
          paddingBottom: '2px',
          minHeight: '32px',
          lineHeight: '22.475px',
        },
      })
      const result = syncComposerHeight(el, 160)
      expect(result.height).toBe(c.expected)
      expect(result.height).toBeGreaterThanOrEqual(c.actual)
      expect(result.overflows).toBe(false)
      expect(el.style.overflowY).toBe('hidden')
    }
  })

  it('includes top and bottom borders in border-box height and preserves min-height without over-inflating it', () => {
    // A bordered box: border 1px top + 1px bottom, min-height 160px, padding 12px + 12px, line-height 23.1px.
    const el = makeTextarea({
      scrollHeight: 158,
      style: {
        borderTopWidth: '1px',
        borderBottomWidth: '1px',
        paddingTop: '12px',
        paddingBottom: '12px',
        minHeight: '160px',
        lineHeight: '23.1px',
      },
    })
    expect(syncComposerHeight(el, 420)).toEqual({ height: 160, overflows: false })
    expect(el.style.height).toBe('160px')
    expect(el.style.overflowY).toBe('hidden')

    // 11 lines: 11 * 23.1 + 24 = 278.1px content (scrollHeight rounds down to 278) + 2px border = 280.1px -> ceil = 281px.
    vi.restoreAllMocks()
    const tall = makeTextarea({
      scrollHeight: 278,
      style: {
        borderTopWidth: '1px',
        borderBottomWidth: '1px',
        paddingTop: '12px',
        paddingBottom: '12px',
        minHeight: '160px',
        lineHeight: '23.1px',
      },
    })
    const result = syncComposerHeight(tall, 420)
    expect(result.height).toBe(281)
    expect(result.height).toBeGreaterThanOrEqual(280.1)
    expect(result.overflows).toBe(false)
    expect(tall.style.overflowY).toBe('hidden')
  })

  it('hides overflow before reading scrollHeight so a previous scrollbar cannot narrow the measured width', () => {
    let overflowAtRead = ''
    const el = makeTextarea({
      scrollHeight: () => {
        overflowAtRead = el.style.overflowY
        return 120
      },
    })
    el.style.overflowY = 'auto'
    el.style.height = '160px'

    syncComposerHeight(el, 160)
    expect(overflowAtRead).toBe('hidden')
    expect(el.style.height).toBe('120px')
    expect(el.style.overflowY).toBe('hidden')
  })

  it('bumps height or switches to auto when post-layout scrollHeight still exceeds a positive clientHeight', () => {
    let phase = 0
    const el = makeTextarea({
      scrollHeight: () => (phase++ === 0 ? 96 : 98),
      clientHeight: 96,
    })
    const capped = syncComposerHeight(el, 96)
    expect(capped).toEqual({ height: 96, overflows: true })
    expect(el.style.overflowY).toBe('auto')
  })
})

describe('syncComposerHeight keeps the page still', () => {
  // jsdom has no layout: give an element a scrollTop that the test can clamp the way a browser does.
  function scrollable(el: Element, top: number) {
    let value = top
    Object.defineProperty(el, 'scrollTop', {
      configurable: true,
      get: () => value,
      set: (next: number) => {
        value = next
      },
    })
  }

  afterEach(() => {
    document.body.replaceChildren()
    Reflect.deleteProperty(document.documentElement, 'scrollTop')
    Reflect.deleteProperty(document, 'scrollingElement')
  })

  it('puts back the scroll offsets of its ancestors and the page when collapsing the box to measure it clamps them', () => {
    const page = document.documentElement
    const scroller = document.createElement('div')
    const wrapper = document.createElement('div')
    const el = makeTextarea({
      scrollHeight: () => {
        // While the box is collapsed the browser clamps the offsets of the containers whose content got shorter.
        if (el.style.height === '0px') {
          scroller.scrollTop = 40
          page.scrollTop = 0
        }
        return 55
      },
    })
    wrapper.append(el)
    scroller.append(wrapper)
    document.body.append(scroller)
    scrollable(scroller, 300)
    scrollable(page, 120)
    Object.defineProperty(document, 'scrollingElement', { configurable: true, value: page })

    expect(syncComposerHeight(el, 160)).toEqual({ height: 55, overflows: false })
    expect(scroller.scrollTop).toBe(300)
    expect(page.scrollTop).toBe(120)
  })

  it('holds the element around the box at its height while measuring, so the layout beside it (the message list) does not move', () => {
    const wrapper = document.createElement('div')
    wrapper.style.minHeight = '8px'
    let heldWhileMeasuring = ''
    const el = makeTextarea({
      scrollHeight: () => {
        heldWhileMeasuring = wrapper.style.minHeight
        return 55
      },
      wrapperHeight: '77.425px',
    })
    wrapper.append(el)
    document.body.append(wrapper)

    syncComposerHeight(el, 160)
    expect(heldWhileMeasuring).toBe('77.425px')
    expect(wrapper.style.minHeight).toBe('8px')
    expect(el.style.height).toBe('55px')
  })
})
