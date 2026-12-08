import { useSyncExternalStore } from 'react'

// What this browser remembers of the first run (an AI coding tool first, then one sentence to the Guide, a global Agent that sets up
// the first project and a hello world):
// - skipped: “Not now” on the start page. The overview no longer opens it by itself; the account menu still does.
// - guideId: the Agent the first message created. The start page opens its conversation instead of creating a second one.
// - done: the Guide's last reply of the first run was shown, with its next steps. The account menu drops “Get started”.
// - pageShown: the reply whose page opened by itself, so it opens by itself only once.
// Storage can be unavailable (a private window): then nothing is remembered and the start page offers itself again.
export interface FirstRun {
  skipped?: boolean
  guideId?: string
  done?: boolean
  pageShown?: string
}

const KEY = 'loop-now.firstRun'
const EMPTY: FirstRun = {}
const listeners = new Set<() => void>()
let cachedRaw: string | null | undefined
let cached: FirstRun = EMPTY

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(KEY)
  } catch {
    return null
  }
}

export function readFirstRun(): FirstRun {
  const raw = readRaw()
  if (raw === cachedRaw) return cached
  cachedRaw = raw
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null
    cached = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as FirstRun) : EMPTY
  } catch {
    cached = EMPTY
  }
  return cached
}

export function updateFirstRun(change: Partial<FirstRun>): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ ...readFirstRun(), ...change }))
  } catch {
    // Nothing to remember it in.
  }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => event.key === KEY && listener()
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useFirstRun(): FirstRun {
  return useSyncExternalStore(subscribe, readFirstRun)
}

// The start page opened by itself in this browser session already: going back to the overview does not bring it back, so a person
// who walks away from it is not sent back to it on every visit.
const SHOWN = 'loop-now.firstRunShown'

export function firstRunShownThisSession(): boolean {
  try {
    return window.sessionStorage.getItem(SHOWN) === '1'
  } catch {
    return false
  }
}

export function markFirstRunShown(): void {
  try {
    window.sessionStorage.setItem(SHOWN, '1')
  } catch {
    // Nothing to remember it in.
  }
}
