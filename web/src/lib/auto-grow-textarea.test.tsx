import { fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { syncAutoGrowTextarea, useAutoGrowTextarea } from './auto-grow-textarea'

function makeTextarea({
  scrollHeight,
  clientHeight = 0,
  style = {},
}: {
  scrollHeight: number | (() => number)
  clientHeight?: number | (() => number)
  style?: Partial<CSSStyleDeclaration>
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
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({
    boxSizing: 'border-box',
    borderTopWidth: '0px',
    borderBottomWidth: '0px',
    paddingTop: '0px',
    paddingBottom: '0px',
    minHeight: '0px',
    maxHeight: 'none',
    lineHeight: '',
    ...style,
  } as CSSStyleDeclaration)
  return el
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('syncAutoGrowTextarea', () => {
  it('keeps overflow-y hidden when content fits below or at the cap, and switches to auto only when content exceeds the cap', () => {
    let scrollHeight = 55
    const el = makeTextarea({ scrollHeight: () => scrollHeight })

    expect(syncAutoGrowTextarea(el, 160)).toEqual({ height: 55, overflows: false })
    expect(el.style.height).toBe('55px')
    expect(el.style.overflowY).toBe('hidden')

    // At the exact cap there is still no overflow.
    scrollHeight = 160
    expect(syncAutoGrowTextarea(el, 160)).toEqual({ height: 160, overflows: false })
    expect(el.style.height).toBe('160px')
    expect(el.style.overflowY).toBe('hidden')

    // One pixel past the cap enables vertical scrolling and caps the box height.
    scrollHeight = 161
    expect(syncAutoGrowTextarea(el, 160)).toEqual({ height: 160, overflows: true })
    expect(el.style.height).toBe('160px')
    expect(el.style.overflowY).toBe('auto')

    // Shrinking back below the cap hides the scrollbar again.
    scrollHeight = 80
    expect(syncAutoGrowTextarea(el, 160)).toEqual({ height: 80, overflows: false })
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
      const result = syncAutoGrowTextarea(el, 160)
      expect(result.height).toBe(c.expected)
      expect(result.height).toBeGreaterThanOrEqual(c.actual)
      expect(result.overflows).toBe(false)
      expect(el.style.overflowY).toBe('hidden')
    }
  })

  it('includes top and bottom borders in border-box height and preserves min-height without over-inflating it', () => {
    // Mirrors PromptEditor: border 1px top + 1px bottom, min-height 160px, padding 12px + 12px, line-height 23.1px.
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
    expect(syncAutoGrowTextarea(el, 420)).toEqual({ height: 160, overflows: false })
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
    const result = syncAutoGrowTextarea(tall, 420)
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

    syncAutoGrowTextarea(el, 160)
    expect(overflowAtRead).toBe('hidden')
    expect(el.style.height).toBe('120px')
    expect(el.style.overflowY).toBe('hidden')
  })

  it('reads CSS max-height when no numeric cap is passed and treats none as unbounded', () => {
    const capped = makeTextarea({
      scrollHeight: 120,
      style: { maxHeight: '96px' },
    })
    expect(syncAutoGrowTextarea(capped)).toEqual({ height: 96, overflows: true })
    expect(capped.style.height).toBe('96px')
    expect(capped.style.overflowY).toBe('auto')

    vi.restoreAllMocks()
    const uncapped = makeTextarea({
      scrollHeight: 500,
      style: { maxHeight: 'none' },
    })
    expect(syncAutoGrowTextarea(uncapped)).toEqual({ height: 500, overflows: false })
    expect(uncapped.style.height).toBe('500px')
    expect(uncapped.style.overflowY).toBe('hidden')
  })

  it('bumps height or switches to auto when post-layout scrollHeight still exceeds a positive clientHeight', () => {
    let phase = 0
    const el = makeTextarea({
      scrollHeight: () => (phase++ === 0 ? 96 : 98),
      clientHeight: 96,
    })
    const capped = syncAutoGrowTextarea(el, 96)
    expect(capped).toEqual({ height: 96, overflows: true })
    expect(el.style.overflowY).toBe('auto')
  })
})

describe('useAutoGrowTextarea', () => {
  function Demo({ maxHeight = 120, respectManualResize = false }: { maxHeight?: number; respectManualResize?: boolean }) {
    const [value, setValue] = useState('')
    const ref = useRef<HTMLTextAreaElement>(null)
    useAutoGrowTextarea(ref, { value, maxHeight, respectManualResize })
    return <textarea ref={ref} aria-label="Draft" value={value} onChange={(event) => setValue(event.target.value)} />
  }

  it('keeps overflow hidden below the cap, switches to auto past the cap, and preserves a user drag when respectManualResize is set', () => {
    render(<Demo maxHeight={120} respectManualResize />)
    const editor = screen.getByLabelText<HTMLTextAreaElement>('Draft')
    let scrollHeight = 60
    let clientHeight = 60
    Object.defineProperty(editor, 'scrollHeight', { configurable: true, get: () => scrollHeight })
    Object.defineProperty(editor, 'clientHeight', { configurable: true, get: () => clientHeight })

    fireEvent.change(editor, { target: { value: 'one' } })
    expect(editor.style.height).toBe('60px')
    expect(editor.style.overflowY).toBe('hidden')

    scrollHeight = 180
    fireEvent.change(editor, { target: { value: 'many lines' } })
    expect(editor.style.height).toBe('120px')
    expect(editor.style.overflowY).toBe('auto')

    // Simulate the user dragging the resize handle taller to 220px.
    editor.style.height = '220px'
    clientHeight = 220
    scrollHeight = 180
    fireEvent.change(editor, { target: { value: 'many lines edited' } })
    expect(editor.style.height).toBe('220px')
    expect(editor.style.overflowY).toBe('hidden')

    // When content grows taller than the user-dragged height, scrolling turns back on without changing height.
    scrollHeight = 260
    fireEvent.change(editor, { target: { value: 'even more lines' } })
    expect(editor.style.height).toBe('220px')
    expect(editor.style.overflowY).toBe('auto')
  })
})
