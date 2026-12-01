import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type UIEvent } from 'react'

// A person's message taller than FOLD_OVER_LINES rendered lines shows only its first FOLDED_LINES lines, like ChatGPT. A message of
// up to 12 lines stays whole, so a fold always hides at least 5 lines: folding one just over the 8 lines shown would save nothing.
export const FOLD_OVER_LINES = 12
export const FOLDED_LINES = 8
// The bubble's text is 16px at line height 1.7; used only when the browser reports no line height in pixels.
const FALLBACK_LINE_HEIGHT = 16 * 1.7
// After closing, the bubble's top is brought back this far below the top of the scrolled area when it was above it.
const CLOSE_MARGIN = 16

export interface Fold {
  // Height of the part shown while folded, in pixels.
  height: number
  // Rendered lines of the text, for the button; null when images, not the text, make the message long.
  lines: number | null
}

// From the rendered heights of the text and of the whole content (text and images) and the line height, the fold to apply, or null to
// show the message whole. Heights are layout pixels, so wrapped lines count: a long paragraph without line breaks folds too.
export function foldFor(textHeight: number, contentHeight: number, lineHeight: number): Fold | null {
  // One pixel of slack: offsetHeight is rounded, and 12 lines must not count as 12.04.
  if (!(lineHeight > 0) || !(contentHeight > FOLD_OVER_LINES * lineHeight + 1)) return null
  const lines = Math.round(textHeight / lineHeight)
  return { height: FOLDED_LINES * lineHeight, lines: lines > FOLD_OVER_LINES ? lines : null }
}

// The messages the person opened, kept while the page lives (not saved): a bubble mounted again, after scrolling through history or
// coming back to the Agent, shows the message the way the person left it.
const opened = new Set<string>()

// Lists that follow the newest content (Agent chat, task node chat) provide a function the bubble calls right after the person opened
// or closed a long message: the content changed size under the reader, and following it to the bottom would move them away.
export const FoldToggleContext = createContext<(() => void) | null>(null)

type Move = { kind: 'open' } | { kind: 'close' } | { kind: 'reveal'; shift: number }

export function useLongMessageFold(foldKey: string | undefined) {
  const regionId = useId()
  const root = useRef<HTMLDivElement>(null)
  const text = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [fold, setFold] = useState<Fold | null>(null)
  const [open, setOpenState] = useState(() => foldKey !== undefined && opened.has(foldKey))
  const move = useRef<Move | null>(null)
  const onToggle = useContext(FoldToggleContext)

  // Measured before the first paint, so a long message never shows whole and then jumps shut, and again whenever the content changes
  // size (a narrower column wraps more lines, an image loads).
  useLayoutEffect(() => {
    const textEl = text.current
    const contentEl = content.current
    if (!textEl || !contentEl) return
    const measure = () => {
      const style = getComputedStyle(textEl)
      const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.7 || FALLBACK_LINE_HEIGHT
      const next = foldFor(textEl.offsetHeight, contentEl.offsetHeight, lineHeight)
      setFold((prev) => (prev?.height === next?.height && prev?.lines === next?.lines ? prev : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(contentEl)
    return () => observer.disconnect()
  }, [])

  const setOpen = (next: boolean, how: Move) => {
    if (foldKey !== undefined) {
      if (next) opened.add(foldKey)
      else opened.delete(foldKey)
    }
    move.current = how
    setOpenState(next)
  }
  const folded = fold !== null && !open

  // The folded part is a box that clips its overflow. The browser scrolls that box when it shows something hidden in it: a match of
  // the page's find, or a focused image. Then the message opens, with the match kept where the browser put it.
  const onRegionScroll = (event: UIEvent<HTMLElement>) => {
    const el = event.currentTarget
    if (!folded || el.scrollTop <= 0) return
    const shift = el.scrollTop
    el.scrollTop = 0
    setOpen(true, { kind: 'reveal', shift })
  }

  useLayoutEffect(() => {
    const how = move.current
    move.current = null
    const el = root.current
    if (!how || !el) return
    const scroller = scrollParent(el)
    if (how.kind === 'reveal') scroller.scrollTop += how.shift
    if (how.kind === 'close') {
      // Closing a long message read to its end would leave the reader far below it: bring its top back into view.
      const top = el.getBoundingClientRect().top - (scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top)
      if (top < 0) scroller.scrollTop += top - CLOSE_MARGIN
    }
    onToggle?.()
  }, [open, onToggle])

  return {
    fold,
    open,
    toggle: () => setOpen(!open, { kind: open ? 'close' : 'open' }),
    onRegionScroll,
    regionId,
    rootRef: root,
    textRef: text,
    contentRef: content,
  }
}

// The nearest ancestor that scrolls vertically, or the page.
function scrollParent(node: HTMLElement): HTMLElement {
  for (let el = node.parentElement; el; el = el.parentElement) {
    const overflow = getComputedStyle(el).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && el.scrollHeight > el.clientHeight) return el
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement
}
