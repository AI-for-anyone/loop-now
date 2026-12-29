import { useCallback, useEffect, useState } from 'react'

const SAVED_MS = 4000

// Whether the line saying that a choice was saved shows: for a few seconds after each save.
export function useSavedNotice(): [shown: boolean, show: () => void] {
  const [savedAt, setSavedAt] = useState<number | null>(null)
  useEffect(() => {
    if (savedAt === null) return
    const timer = setTimeout(() => setSavedAt(null), SAVED_MS)
    return () => clearTimeout(timer)
  }, [savedAt])
  return [savedAt !== null, useCallback(() => setSavedAt(Date.now()), [])]
}
