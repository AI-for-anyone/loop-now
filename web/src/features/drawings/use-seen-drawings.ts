import { useEffect, useSyncExternalStore } from 'react'
import type { Drawing } from '@/api/drawings'
import { seenDrawings } from './seen-drawings'

// Whether an Agent changed a drawing since the person last looked at it.
export function useUnseenDrawing(): (drawing: Drawing) => boolean {
  useSyncExternalStore(seenDrawings.subscribe, seenDrawings.state)
  return seenDrawings.unseen
}

const subscribeVisible = (listener: () => void) => {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}
const isVisible = () => document.visibilityState === 'visible'

// The person looks at a drawing for as long as it is shown and the window is not hidden.
export function useLookAtDrawing(drawing: Drawing | undefined, shown: boolean) {
  const looks = useSyncExternalStore(subscribeVisible, isVisible) && shown
  useEffect(() => {
    if (looks && drawing) seenDrawings.look(drawing)
  }, [looks, drawing])
}
