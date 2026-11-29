import { useCallback, useEffect, useRef, useState } from 'react'

export const COPIED_FLAG_MS = 1500

// A temporary boolean flag (used for "Copied" feedback): stays true for `ms` after `flash()`, restarts the timer on a second
// `flash()`, and clears the timer on `clear()` or unmount so no state update runs after the component is gone.
export function useCopiedFlag(ms = COPIED_FLAG_MS): [boolean, () => void, () => void] {
  const [pulse, setPulse] = useState(0)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (pulse === 0) return
    const timer = setTimeout(() => setPulse(0), ms)
    return () => clearTimeout(timer)
  }, [pulse, ms])

  const flash = useCallback(() => {
    if (mounted.current) setPulse((count) => count + 1)
  }, [])

  const clear = useCallback(() => {
    if (mounted.current) setPulse(0)
  }, [])

  return [pulse > 0, flash, clear]
}
