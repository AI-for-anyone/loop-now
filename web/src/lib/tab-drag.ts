import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { swallowClickOfRelease, swallowNextClick } from './drag-click'

export function moveItem<T>(items: readonly T[], from: number, to: number) {
  const next = [...items]
  if (from !== to && from in next && to in next) next.splice(to, 0, next.splice(from, 1)[0]!)
  return next
}

type Move = (from: number, to: number) => void

function wheel(event: WheelEvent) {
  const strip = event.currentTarget as HTMLElement
  if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX) || strip.scrollWidth <= strip.clientWidth) return
  event.preventDefault()
  strip.scrollLeft += event.deltaY
}

// Each direct child wraps a tab button and its close button. Keep the DOM order
// fixed during the gesture so that measurements and mounted editors stay stable.
export function useTabDrag(move: Move | undefined) {
  const cancel = useRef<(() => void) | null>(null)
  useEffect(() => () => cancel.current?.(), [])

  function onKeyDownCapture(event: ReactKeyEvent<HTMLElement>) {
    if (!move || !event.altKey || event.shiftKey || event.metaKey || event.ctrlKey) return
    const button = event.target
    if (!(button instanceof HTMLElement && button.matches('[role="tab"]'))) return
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    if (!step) return
    event.preventDefault()
    event.stopPropagation()
    const from = Array.from(event.currentTarget.children).indexOf(button.parentElement!)
    if (!event.currentTarget.children[from + step]) return
    move(from, from + step)
    requestAnimationFrame(() => {
      button.focus({ preventScroll: true })
      button.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }

  function onPointerDown(event: ReactPointerEvent<HTMLElement>) {
    if (!move || event.button !== 0 || event.pointerType === 'touch' || cancel.current) return
    const strip = event.currentTarget
    const target = event.target as Element
    if (target.closest('input, button:not([role="tab"])')) return
    const items = Array.from(strip.children) as HTMLElement[]
    const from = items.findIndex((item) => item.contains(target))
    const item = items[from]
    if (!item || items.length < 2 || item.querySelector('input')) return
    const { pointerId, clientX: start } = event
    const focused = document.activeElement
    const scroll = strip.scrollLeft
    const view = strip.getBoundingClientRect()
    const boxes = items.map((el) => el.getBoundingClientRect())
    const box = boxes[from]!
    const gap = boxes[1]!.left - boxes[0]!.right
    const width = box.width + gap
    let x = start
    let to = from
    let dragging = false
    let frame = 0

    const paint = () => {
      const dx = x - start + strip.scrollLeft - scroll
      const shift = Math.max(boxes[0]!.left - box.left, Math.min(dx, boxes.at(-1)!.right - box.right))
      item.style.transform = `translateX(${shift}px)`
      to = from
      // Use the leading edge so a narrow tab can cross a much wider neighbor.
      boxes.forEach((other, i) => {
        const middle = other.left + other.width / 2
        if (i < from && box.left + shift < middle) to = Math.min(i, to)
        if (i > from && box.right + shift > middle) to = i
      })
      items.forEach((el, i) => {
        if (i === from) return
        const offset = i >= to && i < from ? width : i > from && i <= to ? -width : 0
        el.style.transform = `translateX(${offset}px)`
      })
    }
    const autoScroll = () => {
      frame = 0
      const speed = Math.min(0, x - view.left - 32) || Math.max(0, x - view.right + 32)
      if (!speed || strip.scrollWidth <= strip.clientWidth) return
      const before = strip.scrollLeft
      strip.scrollLeft += Math.max(-16, Math.min(16, speed / 2))
      if (before === strip.scrollLeft) return
      paint()
      frame = requestAnimationFrame(autoScroll)
    }
    const track = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return
      x = e.clientX
      if (!dragging) {
        if (Math.abs(x - start) < 4) return
        dragging = true
        // A press focuses the button before the first move. Give the editor
        // its shortcuts back once this becomes a drag instead of a click.
        if (focused instanceof HTMLElement && item.contains(document.activeElement)) focused.focus({ preventScroll: true })
        strip.dataset.reordering = ''
        item.dataset.dragged = ''
      }
      e.preventDefault()
      paint()
      if (!frame) frame = requestAnimationFrame(autoScroll)
    }
    const stop = () => {
      controller.abort()
      cancelAnimationFrame(frame)
      cancel.current = null
      if (!dragging) return
      delete strip.dataset.reordering
      delete item.dataset.dragged
      items.forEach((el) => el.style.removeProperty('transform'))
    }
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    cancel.current = stop
    window.addEventListener('pointermove', track, options)
    window.addEventListener('pointerup', (e) => {
      if (e.pointerId !== pointerId) return
      stop()
      if (!dragging) return
      swallowNextClick()
      if (to !== from && items.length === strip.children.length && items.every((el, i) => strip.children[i] === el)) move(from, to)
    }, options)
    window.addEventListener('pointercancel', (e) => {
      if (e.pointerId === pointerId) stop()
    }, options)
    window.addEventListener('blur', stop, { signal: controller.signal })
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !dragging) return
      e.preventDefault()
      e.stopImmediatePropagation()
      stop()
      swallowClickOfRelease(pointerId)
    }, options)
  }

  const ref = useRef<HTMLDivElement | null>(null)
  const attach = useCallback((strip: HTMLDivElement | null) => {
    ref.current?.removeEventListener('wheel', wheel)
    ref.current = strip
    strip?.addEventListener('wheel', wheel, { passive: false })
  }, [])
  return { ref, props: { ref: attach, onPointerDown, onKeyDownCapture } }
}
