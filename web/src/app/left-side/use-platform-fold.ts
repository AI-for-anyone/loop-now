import { useEffect, useSyncExternalStore } from 'react'
import { matchPath } from 'react-router'
import type { Schemas } from '@/api/client'

// Whether the platform's Agents are folded away on the left side, kept in this browser. They are open until the person folds them.
export const PLATFORM_FOLDED_KEY = 'loop-now.sidebar-platform-folded'
// The platform Agent whose page opened them last, kept in the tab: folded on that page they stay folded, also after a reload.
const OPENED_FOR_KEY = 'loop-now.sidebar-platform-opened-for'

function stored(storage: 'localStorage' | 'sessionStorage', key: string): string | null {
  try {
    return window[storage].getItem(key)
  } catch {
    return null
  }
}

function store(storage: 'localStorage' | 'sessionStorage', key: string, value: string | null): void {
  try {
    if (value === null) window[storage].removeItem(key)
    else window[storage].setItem(key, value)
  } catch {
    // Without browser storage it holds until the page is left.
  }
}

// One state for the left side and the drawers, which are only there while they are open. null: not read yet.
let folded: boolean | null = null
let openedFor: string | null | undefined
const listeners = new Set<() => void>()

const isFolded = () => (folded ??= stored('localStorage', PLATFORM_FOLDED_KEY) === 'true')

function setFolded(next: boolean): void {
  if (isFolded() === next) return
  folded = next
  store('localStorage', PLATFORM_FOLDED_KEY, String(next))
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

const toggle = () => setFolded(!isFolded())

export const usePlatformFold = () => ({ folded: useSyncExternalStore(subscribe, isFolded), toggle })

// Going to the page of a platform Agent opens them, once for each visit. It belongs to the frame of the console, which is there also while
// the left side is not.
export function useOpenPlatformForPage(pathname: string): void {
  const agentId = matchPath('/platform/agents/:agentId/*', pathname)?.params.agentId ?? null
  useEffect(() => {
    openedFor ??= stored('sessionStorage', OPENED_FOR_KEY)
    if (openedFor === agentId) return
    openedFor = agentId
    store('sessionStorage', OPENED_FOR_KEY, agentId)
    if (agentId !== null) setFolded(false)
  }, [agentId])
}

// Whether a platform Agent asks the person something. Outside identities and the platform's own notices have no project either.
export const platformWaits = (questions: Schemas['InboxPending']['questions'] = []) =>
  questions.some(({ message, projectId }) => projectId === null && message.from.kind === 'agent')

export function resetPlatformFoldForTest(): void {
  folded = null
  openedFor = undefined
}
