import { useLayoutEffect, useRef, type RefObject } from 'react'

export interface AutoGrowResult {
  height: number
  overflows: boolean
}

export interface UseAutoGrowTextareaOptions {
  value: string
  // Maximum border-box height in CSS pixels. When omitted, reads CSS max-height (falling back to unbounded).
  maxHeight?: number | (() => number)
  // Extra dependency that affects textarea height (such as conditional top padding or opening a panel).
  extraDep?: unknown
  // Re-run on window resize (for caps derived from window.innerHeight).
  watchViewport?: boolean
  // Preserve manual drag height on resize-y textareas while still syncing overflow-y.
  respectManualResize?: boolean
}

// Parse a CSS pixel length (e.g. "22.475px"); returns 0 when absent or non-numeric (such as "" in jsdom or "normal").
const px = (value: string): number => {
  const n = Number.parseFloat(value)
  return Number.isFinite(n) ? n : 0
}

function resolveCap(style: CSSStyleDeclaration | null, maxHeight?: number): number {
  if (maxHeight !== undefined && Number.isFinite(maxHeight) && maxHeight > 0) return maxHeight
  if (style && style.maxHeight && style.maxHeight !== 'none') {
    const cssMax = px(style.maxHeight)
    if (cssMax > 0) return cssMax
  }
  return Number.POSITIVE_INFINITY
}

// Measure the border-box height needed to fit all text without clipping or subpixel vertical overflow.
// Hides overflow-y before measuring so a previously visible classic scrollbar does not narrow the text width
// and inflate wrapped line count, then keeps overflow-y hidden whenever content fits within the cap and
// switches to auto only when content actually exceeds it.
export function syncAutoGrowTextarea(editor: HTMLTextAreaElement, maxHeight?: number): AutoGrowResult {
  editor.style.overflowY = 'hidden'
  editor.style.height = '0px'

  const style = typeof getComputedStyle === 'function' ? getComputedStyle(editor) : null
  const borderBox = style?.boxSizing !== 'content-box'
  const borderY = borderBox && style ? px(style.borderTopWidth) + px(style.borderBottomWidth) : 0
  const paddingY = style ? px(style.paddingTop) + px(style.paddingBottom) : 0
  const minHeight = style ? px(style.minHeight) : 0
  const lineHeight = style ? px(style.lineHeight) : 0

  const scrollHeight = editor.scrollHeight
  let contentHeight = scrollHeight + borderY

  // scrollHeight is rounded to an integer by CSSOM View, so fractional line-heights (for example
  // 15.5px * 1.45 = 22.475px -> 32.475px on one line) round down to 32px. At 125% zoom or 2x DPR,
  // Blink sees 32.475px > 32px and draws a scrollbar on a one-line box. Reconstruct the exact unrounded
  // line multiple when scrollHeight matches one, and always ceil so the box is never below its content.
  if (scrollHeight > 0 && lineHeight > 0 && scrollHeight > paddingY) {
    const lines = Math.round((scrollHeight - paddingY) / lineHeight)
    if (lines > 0) {
      const exact = lines * lineHeight + paddingY + borderY
      if (Math.abs(exact - contentHeight) < 1) {
        contentHeight = Math.max(contentHeight, exact)
      }
    }
  }

  const needed = Math.max(Math.ceil(contentHeight), Math.ceil(minHeight))
  const cap = resolveCap(style, maxHeight)
  const overflows = needed > cap
  const height = Math.min(needed, cap)

  editor.style.height = `${height}px`
  editor.style.overflowY = overflows ? 'auto' : 'hidden'

  // Guard against tall fallback glyphs or emoji whose rendered scrollHeight exceeds clientHeight even after sizing.
  if (!overflows && editor.clientHeight > 0 && editor.scrollHeight > editor.clientHeight) {
    const adjusted = Math.ceil(editor.scrollHeight + borderY)
    if (adjusted > cap) {
      editor.style.height = `${cap}px`
      editor.style.overflowY = 'auto'
      return { height: cap, overflows: true }
    }
    editor.style.height = `${adjusted}px`
    return { height: adjusted, overflows: false }
  }

  return { height, overflows }
}

// Keep a manually resized textarea's chosen height intact while still hiding overflow-y whenever content fits.
function syncManualOverflow(editor: HTMLTextAreaElement) {
  editor.style.overflowY = 'hidden'
  if (editor.clientHeight > 0 && editor.scrollHeight > editor.clientHeight) {
    editor.style.overflowY = 'auto'
  }
}

export function useAutoGrowTextarea(
  ref: RefObject<HTMLTextAreaElement | null>,
  { value, maxHeight, extraDep, watchViewport = false, respectManualResize = false }: UseAutoGrowTextareaOptions,
) {
  const maxHeightRef = useRef(maxHeight)
  const lastSetHeight = useRef<string | null>(null)
  const manuallyResized = useRef(false)

  useLayoutEffect(() => {
    maxHeightRef.current = maxHeight
  })

  useLayoutEffect(() => {
    const editor = ref.current
    if (!editor) return

    const resize = () => {
      if (
        respectManualResize &&
        lastSetHeight.current !== null &&
        editor.style.height !== '' &&
        editor.style.height !== lastSetHeight.current
      ) {
        manuallyResized.current = true
      }
      if (respectManualResize && manuallyResized.current) {
        syncManualOverflow(editor)
        return
      }
      const capSpec = maxHeightRef.current
      const cap = typeof capSpec === 'function' ? capSpec() : capSpec
      syncAutoGrowTextarea(editor, cap)
      lastSetHeight.current = editor.style.height
    }

    resize()

    let cancelled = false
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined
    if (fonts && fonts.status !== 'loaded') {
      void fonts.ready.then(() => {
        if (!cancelled) resize()
      })
    }

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      let width = editor.getBoundingClientRect().width
      observer = new ResizeObserver(() => {
        const nextWidth = editor.getBoundingClientRect().width
        if (
          respectManualResize &&
          lastSetHeight.current !== null &&
          editor.style.height !== '' &&
          editor.style.height !== lastSetHeight.current
        ) {
          manuallyResized.current = true
          syncManualOverflow(editor)
          width = nextWidth
          return
        }
        if (nextWidth !== width) {
          width = nextWidth
          resize()
        }
      })
      observer.observe(editor)
    }

    if (watchViewport && typeof window !== 'undefined') {
      window.addEventListener('resize', resize)
    }

    return () => {
      cancelled = true
      observer?.disconnect()
      if (watchViewport && typeof window !== 'undefined') {
        window.removeEventListener('resize', resize)
      }
    }
  }, [ref, value, extraDep, watchViewport, respectManualResize])
}
