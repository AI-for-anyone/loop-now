import { useCallback, useEffect, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'

// Dragging rows of the sidebar up and down to reorder them, with plain pointer events: a list is an element whose direct children marked
// data-reorder-item are its rows, in order. A press on a row (not on a button in it) becomes a drag once the pointer has moved a few
// pixels, so a click still opens the row; the click that ends a drag is swallowed. While dragging, `drag` says which list, which row and
// the gap it would land in (0 = before the first row), with where to draw the drop line; the row only lands in its own list, whatever the
// pointer is over. Near the top or bottom edge of the scrolling tree the tree scrolls. Escape cancels. Mouse and pen only: on a touch
// screen a press scrolls (the phone drawer reorders from the row's ⋯ menu).

export type SidebarDrag = {
  list: string
  from: number
  gap: number
  // Top of the drop line in px, from the top of the list element.
  lineTop: number
}

// The row would stay where it is: no line, nothing to save.
export const isNoMove = (drag: SidebarDrag) => drag.gap === drag.from || drag.gap === drag.from + 1

// The index the row moves to once it lands in drag.gap.
export const landingIndex = (drag: SidebarDrag) => (drag.gap > drag.from ? drag.gap - 1 : drag.gap)

const SLOP = 4
const EDGE = 32
const MAX_SCROLL_STEP = 14

// The gap the pointer at y points to: before the first row whose middle is below y.
export function gapAt(rows: readonly { top: number; bottom: number }[], y: number): number {
  let gap = 0
  for (const row of rows) if ((row.top + row.bottom) / 2 < y) gap++
  return gap
}

function swallowNextClick() {
  const swallow = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
  }
  window.addEventListener('click', swallow, { capture: true, once: true })
  // The click of this release, if any, is dispatched before timers run.
  window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0)
}

function swallowClickOfRelease(pointerId: number) {
  const done = () => {
    window.removeEventListener('pointerup', onUp, true)
    window.removeEventListener('pointercancel', onCancel, true)
    window.removeEventListener('pointerdown', done, true)
  }
  const onUp = (up: PointerEvent) => {
    if (up.pointerId !== pointerId) return
    done()
    swallowNextClick()
  }
  const onCancel = (cancel: PointerEvent) => {
    if (cancel.pointerId === pointerId) done()
  }
  window.addEventListener('pointerup', onUp, true)
  window.addEventListener('pointercancel', onCancel, true)
  // A new press means the release was missed (let go outside the window): its click is wanted.
  window.addEventListener('pointerdown', done, true)
}

export function useSidebarDrag(scrollRef: RefObject<HTMLElement | null>, onDrop: (list: string, from: number, to: number) => void) {
  const [drag, setDrag] = useState<SidebarDrag | null>(null)
  const onDropRef = useRef(onDrop)
  useEffect(() => {
    onDropRef.current = onDrop
  })
  const stopRef = useRef<(() => void) | null>(null)
  useEffect(() => () => stopRef.current?.(), [])

  const start = useCallback(
    (event: ReactPointerEvent<HTMLElement>, list: string, index: number) => {
      if (event.button !== 0 || event.pointerType === 'touch' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (event.target instanceof Element && event.target.closest('button, input, [role="menuitem"]')) return
      const handle = event.currentTarget
      const row = handle.closest<HTMLElement>('[data-reorder-item]')
      const listEl = row?.parentElement
      if (!row || !listEl) return
      stopRef.current?.()

      const pointerId = event.pointerId
      const startX = event.clientX
      const startY = event.clientY
      let lastY = startY
      let dragging = false
      let current: SidebarDrag | null = null
      let frame = 0

      const rows = () => [...listEl.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.hasAttribute('data-reorder-item'))
      const measure = () => {
        const els = rows()
        if (els.length === 0) return
        const rects = els.map((el) => el.getBoundingClientRect())
        const gap = gapAt(rects, lastY)
        const top = listEl.getBoundingClientRect().top
        const lineTop = Math.round(gap < rects.length ? rects[gap].top - top - 1 : rects[rects.length - 1].bottom - top + 1)
        if (current && current.gap === gap && current.lineTop === lineTop) return
        current = { list, from: index, gap, lineTop }
        setDrag(current)
      }
      const scroll = () => {
        frame = 0
        const scroller = scrollRef.current
        if (!dragging || !scroller) return
        const box = scroller.getBoundingClientRect()
        const over = lastY < box.top + EDGE ? lastY - (box.top + EDGE) : lastY > box.bottom - EDGE ? lastY - (box.bottom - EDGE) : 0
        if (over === 0) return
        const step = Math.sign(over) * Math.min(MAX_SCROLL_STEP, Math.ceil(Math.abs(over) / 3))
        const before = scroller.scrollTop
        scroller.scrollTop = before + step
        if (scroller.scrollTop === before) return
        measure()
        frame = window.requestAnimationFrame(scroll)
      }

      const onMove = (move: PointerEvent) => {
        if (move.pointerId !== pointerId) return
        lastY = move.clientY
        if (!dragging) {
          if (Math.hypot(move.clientX - startX, move.clientY - startY) < SLOP) return
          dragging = true
          try {
            handle.setPointerCapture(pointerId)
          } catch {
            // The pointer may already be gone; the window listeners still see it.
          }
          document.documentElement.dataset.sidebarDragging = 'true'
          window.getSelection()?.removeAllRanges()
        }
        move.preventDefault()
        measure()
        if (!frame) frame = window.requestAnimationFrame(scroll)
      }
      const finish = (drop: boolean) => {
        const last = current
        const moved = dragging
        stop()
        if (moved) swallowNextClick()
        if (drop && last && !isNoMove(last)) onDropRef.current(list, last.from, landingIndex(last))
      }
      const onUp = (up: PointerEvent) => {
        if (up.pointerId === pointerId) finish(true)
      }
      const onCancel = (cancel: PointerEvent) => {
        if (cancel.pointerId === pointerId) finish(false)
      }
      const onKey = (key: KeyboardEvent) => {
        if (key.key !== 'Escape' || !dragging) return
        key.preventDefault()
        key.stopPropagation()
        stop()
        // The button is still down: the click to swallow comes when it is let go.
        swallowClickOfRelease(pointerId)
      }
      function stop() {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
        window.removeEventListener('keydown', onKey, true)
        if (frame) window.cancelAnimationFrame(frame)
        frame = 0
        delete document.documentElement.dataset.sidebarDragging
        if (current) setDrag(null)
        current = null
        stopRef.current = null
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
      window.addEventListener('keydown', onKey, true)
      stopRef.current = stop
    },
    [scrollRef],
  )

  return { drag, start }
}

// Props for the element a row is dragged by: the press starts a drag, and the browser's own dragging of links and text is turned off.
export function dragHandleProps(enabled: boolean, start: (event: ReactPointerEvent<HTMLElement>) => void) {
  if (!enabled) return {}
  return {
    onPointerDown: start,
    onDragStart: (event: DragEvent) => event.preventDefault(),
  }
}
