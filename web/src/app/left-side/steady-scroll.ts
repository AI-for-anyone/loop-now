import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

// Where the scrolled list belongs once its top has moved from was.top to now.top: scrolled by as much more or less, so its rows stay
// where they are on the screen. At its very start it stays there, and the rows move with it.
export function steadyScroll(was: { top: number; scroll: number }, now: { top: number; scroll: number; max: number }): number {
  const moved = now.top - was.top
  if (moved === 0) return now.scroll
  // A list that got taller can have been moved back to its new end by the browser; what counts is where it was before that.
  const from = moved < 0 && now.scroll >= now.max - 1 ? Math.max(was.scroll, now.scroll) : now.scroll
  return from > 0 ? Math.max(0, from + moved) : 0
}

// Keeps the rows of a scrolled list still while something above the list comes, grows, shrinks or goes: a click must not land on the
// row that has just moved under the pointer. above: changes with what this component puts there; everything else shows in the height
// of the list, which is what the space above it leaves.
export function useSteadyScroll(ref: RefObject<HTMLElement | null>, above: unknown) {
  const was = useRef<{ top: number; scroll: number } | null>(null)
  const settle = useCallback(() => {
    const list = ref.current
    // Not displayed (the window is narrow) it has no place to measure; once shown again it is compared with the last one it had.
    if (!list || list.clientHeight === 0) return
    const top = list.offsetTop
    if (was.current && was.current.top !== top) {
      const scroll = steadyScroll(was.current, { top, scroll: list.scrollTop, max: list.scrollHeight - list.clientHeight })
      if (scroll !== list.scrollTop) list.scrollTop = scroll
    }
    was.current = { top, scroll: list.scrollTop }
  }, [ref])

  // Before the effects that bring a row into view, which count from where the list then stands.
  useLayoutEffect(settle, [settle, above])

  useEffect(() => {
    const list = ref.current
    if (!list) return
    const observer = new ResizeObserver(settle)
    observer.observe(list)
    list.addEventListener('scroll', settle, { passive: true })
    return () => {
      observer.disconnect()
      list.removeEventListener('scroll', settle)
    }
  }, [ref, settle])
}
