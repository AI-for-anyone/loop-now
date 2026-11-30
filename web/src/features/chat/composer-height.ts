import { useLayoutEffect, useRef, type RefObject } from 'react'

// Height of the chat composer's text box: it grows with its text up to a cap, keeps overflow-y hidden while the text fits
// and scrolls only once the text is taller than the cap.

// Parse a CSS pixel length (e.g. "22.475px"); returns 0 when absent or non-numeric (such as "" in jsdom or "normal").
const px = (value: string): number => {
  const n = Number.parseFloat(value)
  return Number.isFinite(n) ? n : 0
}

// Collapsing the box to measure it shortens what is around it for a moment, and the browser then clamps the scroll offset
// of every container that got shorter, so a scrolled page or message list would jump while typing. Hold the element around
// the box at its height while measuring, so the layout beside it keeps its size, and put back the scroll offsets of the
// box's ancestors and the page afterwards.
function holdStill(editor: HTMLTextAreaElement): () => void {
  const offsets: Array<[Element, number]> = []
  for (let el = editor.parentElement; el; el = el.parentElement) offsets.push([el, el.scrollTop])
  const page = document.scrollingElement
  if (page && !offsets.some(([el]) => el === page)) offsets.push([page, page.scrollTop])

  const wrapper = editor.parentElement
  const height = wrapper ? px(getComputedStyle(wrapper).height) : 0
  const minHeight = wrapper?.style.minHeight ?? ''
  if (wrapper && height > 0) wrapper.style.minHeight = `${height}px`

  return () => {
    if (wrapper && height > 0) wrapper.style.minHeight = minHeight
    for (const [el, top] of offsets) if (el.scrollTop !== top) el.scrollTop = top
  }
}

// Set the box's border-box height to fit all its text up to maxHeight and return that height and whether the text scrolls,
// without moving any scroll container.
export function syncComposerHeight(editor: HTMLTextAreaElement, maxHeight: number): { height: number; overflows: boolean } {
  const release = holdStill(editor)
  try {
    return measure(editor, maxHeight)
  } finally {
    release()
  }
}

// Hides overflow-y before measuring so a previously visible classic scrollbar does not narrow the text width
// and inflate the wrapped line count.
function measure(editor: HTMLTextAreaElement, maxHeight: number): { height: number; overflows: boolean } {
  editor.style.overflowY = 'hidden'
  editor.style.height = '0px'

  const style = getComputedStyle(editor)
  const borderY = style.boxSizing !== 'content-box' ? px(style.borderTopWidth) + px(style.borderBottomWidth) : 0
  const paddingY = px(style.paddingTop) + px(style.paddingBottom)
  const lineHeight = px(style.lineHeight)

  const scrollHeight = editor.scrollHeight
  let contentHeight = scrollHeight + borderY

  // scrollHeight is rounded to an integer by CSSOM View, so fractional line-heights (for example
  // 15.5px * 1.45 = 22.475px -> 32.475px on one line) round down to 32px. At 125% zoom or 2x DPR,
  // Blink sees 32.475px > 32px and draws a scrollbar on a one-line box. Reconstruct the exact unrounded
  // line multiple when scrollHeight matches one, and always ceil so the box is never below its content.
  if (scrollHeight > paddingY && lineHeight > 0) {
    const lines = Math.round((scrollHeight - paddingY) / lineHeight)
    const exact = lines * lineHeight + paddingY + borderY
    if (lines > 0 && Math.abs(exact - contentHeight) < 1) contentHeight = Math.max(contentHeight, exact)
  }

  const needed = Math.max(Math.ceil(contentHeight), Math.ceil(px(style.minHeight)))
  const overflows = needed > maxHeight
  const height = Math.min(needed, maxHeight)

  editor.style.height = `${height}px`
  editor.style.overflowY = overflows ? 'auto' : 'hidden'

  // Guard against tall fallback glyphs or emoji whose rendered scrollHeight exceeds clientHeight even after sizing.
  if (!overflows && editor.clientHeight > 0 && editor.scrollHeight > editor.clientHeight) {
    const adjusted = Math.ceil(editor.scrollHeight + borderY)
    if (adjusted > maxHeight) {
      editor.style.height = `${maxHeight}px`
      editor.style.overflowY = 'auto'
      return { height: maxHeight, overflows: true }
    }
    editor.style.height = `${adjusted}px`
    return { height: adjusted, overflows: false }
  }

  return { height, overflows }
}

// Resize the composer's text box when its text, its top padding (extraDep), its width, the window or the loaded fonts change.
export function useComposerHeight(
  ref: RefObject<HTMLTextAreaElement | null>,
  { value, maxHeight, extraDep }: { value: string; maxHeight: () => number; extraDep?: unknown },
) {
  const maxHeightRef = useRef(maxHeight)

  useLayoutEffect(() => {
    maxHeightRef.current = maxHeight
  })

  useLayoutEffect(() => {
    const editor = ref.current
    if (!editor) return

    const resize = () => {
      syncComposerHeight(editor, maxHeightRef.current())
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
        if (nextWidth !== width) {
          width = nextWidth
          resize()
        }
      })
      observer.observe(editor)
    }

    window.addEventListener('resize', resize)

    return () => {
      cancelled = true
      observer?.disconnect()
      window.removeEventListener('resize', resize)
    }
  }, [ref, value, extraDep])
}
