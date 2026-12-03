import { createContext, useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

// A person's message taller than FOLD_OVER_LINES rendered lines shows only its first FOLDED_LINES lines, like ChatGPT. A message of
// up to 12 lines stays whole, so a fold always hides at least 5 lines: folding one just over the 8 lines shown would save nothing.
export const FOLD_OVER_LINES = 12
export const FOLDED_LINES = 8
// The bubble's text is 16px at line height 1.7; used only when the browser reports no line height in pixels.
const FALLBACK_LINE_HEIGHT = 16 * 1.7
// After closing, the bubble's top is brought back this far below the top of the visible area when it was above it.
const CLOSE_MARGIN = 16

// How a long message folds. The text is cut where its 9th rendered line starts: the part before is shown, the part after sits in an
// element with hidden="until-found". The browser's find still searches that part, and opens it (beforematch) when it has a match there.
export interface Fold {
  // Rendered lines of the whole text, for the button.
  lines: number
  // Offset in the text where the hidden part starts.
  split: number
  // Height of the lines shown, in pixels.
  height: number
  // The bubble's width with the whole text laid out, kept while folded so that opening does not change it.
  width: number
}

// The text's rendered line count when it is long enough to fold, or null to show it whole. Heights are layout pixels, so wrapped lines
// count: a long paragraph without line breaks folds too. One pixel of slack: offsetHeight is rounded, and 12 lines must not read as 12.04.
export function foldLines(textHeight: number, lineHeight: number): number | null {
  if (!(lineHeight > 0) || !(textHeight > FOLD_OVER_LINES * lineHeight + 1)) return null
  return Math.round(textHeight / lineHeight)
}

// The messages the person opened, kept while the page lives (not saved): a bubble mounted again, after scrolling through history or
// coming back to the Agent, shows the message the way the person left it.
const opened = new Set<string>()

// Lists that follow the newest content (Agent chat, task node chat) provide a function the bubble calls right after a long message
// opened (from its button or the browser's find) or closed, and a platform stamp right after the message under it unfolded or folded:
// the content changed size under the reader, and following it to the bottom would move them away.
export const FoldToggleContext = createContext<((opened: boolean) => void) | null>(null)

export function useLongMessageFold(text: string, foldKey: string | undefined) {
  const regionId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLDivElement>(null)
  const restRef = useRef<HTMLSpanElement>(null)
  const [fold, setFold] = useState<Fold | null>(null)
  const [open, setOpenState] = useState(() => foldKey !== undefined && opened.has(foldKey))
  const move = useRef<'open' | 'close' | null>(null)
  const onToggle = useContext(FoldToggleContext)
  const folded = fold !== null && !open

  const setOpen = (next: boolean) => {
    if (foldKey !== undefined) {
      if (next) opened.add(foldKey)
      else opened.delete(foldKey)
    }
    move.current = next ? 'open' : 'close'
    setOpenState(next)
  }

  // Measured before the first paint, so a long message never shows whole and then jumps shut, and again whenever the column or the
  // text changes size (a narrower window wraps more lines, the font loads).
  useLayoutEffect(() => {
    const root = rootRef.current
    const bubble = bubbleRef.current
    const textEl = textRef.current
    const rest = restRef.current
    if (!root || !bubble || !textEl || !rest) return
    const update = () => {
      const next = measureFold(bubble, textEl, rest)
      setFold((prev) => (sameFold(prev, next) ? prev : next))
    }
    update()
    listenForCopy()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(root)
    observer.observe(textEl)
    return () => observer.disconnect()
  }, [text])

  // React writes hidden only as a yes/no attribute, so "until-found" is set here, before the paint.
  useLayoutEffect(() => {
    const rest = restRef.current
    if (!rest) return
    if (folded) rest.setAttribute('hidden', 'until-found')
    else rest.removeAttribute('hidden')
  }, [folded])

  // The browser's find has a match in the hidden part: it fires beforematch, then shows the part and scrolls to the match. Open the
  // message at once, so the match is scrolled to where it is in the opened message.
  useLayoutEffect(() => {
    const rest = restRef.current
    if (!rest || !folded) return
    const onMatch = () => flushSync(() => setOpen(true))
    rest.addEventListener('beforematch', onMatch)
    return () => rest.removeEventListener('beforematch', onMatch)
  })

  useLayoutEffect(() => {
    const how = move.current
    move.current = null
    const root = rootRef.current
    if (!how || !root) return
    // Closing a long message read to its end would leave the reader far below it: bring its top back into view.
    if (how === 'close') bringTopIntoView(root)
    onToggle?.(how === 'open')
  }, [open, onToggle])

  return { fold, open, toggle: () => setOpen(!open), regionId, rootRef, bubbleRef, textRef, restRef }
}

function sameFold(a: Fold | null, b: Fold | null) {
  if (a === null || b === null) return a === b
  return a.lines === b.lines && a.split === b.split && a.height === b.height && Math.abs(a.width - b.width) < 0.5
}

// Lays the whole text out for a moment (the hidden part inline again, the bubble at its own width), measures it and puts everything
// back. Nothing is painted in between.
function measureFold(bubble: HTMLElement, textEl: HTMLElement, rest: HTMLElement): Fold | null {
  const restore = showWhole(rest)
  const minWidth = bubble.style.minWidth
  bubble.style.minWidth = ''
  try {
    const style = getComputedStyle(textEl)
    const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.7 || FALLBACK_LINE_HEIGHT
    const lines = foldLines(textEl.offsetHeight, lineHeight)
    if (lines === null) return null
    // A character is shown when the text up to and including it ends within the first 8 lines; half a line of slack covers glyphs
    // that reach past their line box.
    const split = lastFitting(textEl, (FOLDED_LINES + 0.5) * lineHeight)
    return { lines, split, height: FOLDED_LINES * lineHeight, width: bubble.getBoundingClientRect().width }
  } finally {
    bubble.style.minWidth = minWidth
    restore()
  }
}

// The hidden part laid out inline, as if open; the returned function puts it back.
function showWhole(rest: HTMLElement) {
  const hidden = rest.getAttribute('hidden')
  const display = rest.style.display
  rest.removeAttribute('hidden')
  rest.style.display = 'inline'
  return () => {
    if (hidden !== null) rest.setAttribute('hidden', hidden)
    rest.style.display = display
  }
}

// The largest offset in the element's text whose prefix ends no lower than limit below the element's top (a binary search: the
// prefix's bottom only grows with its length). Never inside a surrogate pair.
function lastFitting(el: HTMLElement, limit: number): number {
  const nodes: Text[] = []
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text)
  const total = nodes.reduce((sum, node) => sum + node.length, 0)
  if (nodes.length === 0) return 0
  const top = el.getBoundingClientRect().top
  const range = document.createRange()
  range.setStart(nodes[0], 0)
  const at = (offset: number): [Text, number] => {
    for (const node of nodes) {
      if (offset <= node.length) return [node, offset]
      offset -= node.length
    }
    return [nodes[nodes.length - 1], nodes[nodes.length - 1].length]
  }
  const fits = (offset: number) => {
    range.setEnd(...at(offset))
    return range.getBoundingClientRect().bottom - top <= limit
  }
  let low = 0
  let high = total
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (fits(mid)) low = mid
    else high = mid - 1
  }
  const [node, offset] = at(low)
  const code = node.data.charCodeAt(offset - 1)
  return offset > 0 && code >= 0xd800 && code <= 0xdbff ? low - 1 : low
}

// The hidden part of a folded message is not rendered, so the browser would leave it out of a copied selection. For the copy, the folded
// parts the selection spans are laid out inline again (the copied text reads as if the messages were open); they fold back in the next
// frame, before anything is painted.
let copyListening = false
function listenForCopy() {
  if (copyListening) return
  copyListening = true
  document.addEventListener('copy', () => {
    const selection = document.getSelection()
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return
    const ranges = Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index))
    const rests = [...document.querySelectorAll<HTMLElement>('[data-fold-rest="folded"]')].filter((rest) => ranges.some((range) => range.intersectsNode(rest)))
    if (rests.length === 0) return
    const restores = rests.map(showWhole)
    requestAnimationFrame(() => restores.forEach((restore) => restore()))
  })
}

function bringTopIntoView(el: HTMLElement) {
  const scroller = scrollParent(el)
  const rect = el.getBoundingClientRect()
  const top = visibleTop(el, scroller, rect.left + rect.width / 2)
  if (rect.top < top) scroller.scrollTop += rect.top - top - CLOSE_MARGIN
}

// The nearest ancestor that scrolls vertically, or the page.
export function scrollParent(node: HTMLElement): HTMLElement {
  for (let el = node.parentElement; el; el = el.parentElement) {
    const overflow = getComputedStyle(el).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && el.scrollHeight > el.clientHeight) return el
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement
}

// The top of the scrolled area that nothing covers. A page that scrolls as a whole (the task page on a phone) keeps its sticky top bar
// over the content: a bar is a sticky or fixed element at the area's top edge that does not contain el.
function visibleTop(el: HTMLElement, scroller: HTMLElement, x: number): number {
  let top = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top
  const point = Math.min(Math.max(x, 0), window.innerWidth - 1)
  for (const hit of document.elementsFromPoint?.(point, Math.max(top, 0) + 1) ?? []) {
    for (let node: Element | null = hit; node && !node.contains(el); node = node.parentElement) {
      const position = getComputedStyle(node).position
      if (position === 'sticky' || position === 'fixed') {
        top = Math.max(top, node.getBoundingClientRect().bottom)
        break
      }
    }
  }
  return top
}
