import { useSyncExternalStore } from 'react'

// Code that loads with its first use and then stays, as a hook: undefined until it is there, 'failed' when it cannot be had (the files of an
// older version may be gone after an update). React's lazy would do the same slower: for 300 ms after a Suspense fallback React holds back
// what comes in its place, and between the click on a drawing and its editor there were two of those.
export function later<Code extends object>(load: () => Promise<Code>) {
  let code: Code | 'failed' | undefined
  let asked = false
  const listeners = new Set<() => void>()
  const settle = (next: Code | 'failed') => {
    code = next
    listeners.forEach((listener) => listener())
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    if (!asked) {
      asked = true
      load().then(settle, () => settle('failed'))
    }
    return () => void listeners.delete(listener)
  }
  const now = () => code
  return () => useSyncExternalStore(subscribe, now)
}
