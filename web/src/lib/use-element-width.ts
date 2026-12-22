import { useCallback, useState } from 'react'

// The width of an element in pixels, for layouts that depend on the room a page really has (the file panel can take part of it) and not
// on the window. Null until it is measured.
export function useElementWidth<T extends HTMLElement>(): [(element: T | null) => (() => void) | undefined, number | null] {
  const [width, setWidth] = useState<number | null>(null)
  const ref = useCallback((element: T | null) => {
    if (!element) return
    const measure = () => {
      if (element.clientWidth > 0) setWidth(element.clientWidth)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}
