import { createContext } from 'react'
import { useLocation } from 'react-router'
import { useInboxPending } from '@/api/console-inbox'

// The phone shell's top bar: which page's content shows in it (see PhoneBar), and what the shell gives the pages.

type Entry = { id: string; priority: number; seq: number }
let entries: Entry[] = []
let seq = 0
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((listener) => listener())
export const subscribeBar = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const topBarEntry = () => {
  let best: Entry | null = null
  for (const entry of entries) if (!best || entry.priority > best.priority || (entry.priority === best.priority && entry.seq > best.seq)) best = entry
  return best?.id ?? null
}

// What the shell gives the bar: the element the bar content is drawn into, and opening the drawer.
export interface PhoneShell {
  slot: HTMLElement | null
  openDrawer: () => void
}
export const PhoneShellContext = createContext<PhoneShell | null>(null)

// Round 44px icon button in the bar.
export const barButtonClass =
  'relative inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink outline-none transition-colors active:bg-surface-active focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-40'

// The agent id of the page shown (a project's or the platform's Agent), or null.
function routeAgentId(pathname: string): string | null {
  const parts = pathname.split('/').filter(Boolean)
  if (parts[0] === 'p' && parts[2] === 'agents') return parts[3] ?? null
  if (parts[0] === 'platform' && parts[1] === 'agents') return parts[2] ?? null
  return null
}

// Whether something waits for the person away from this page: an open question from another Agent or a task.
export function useWaitingElsewhere(): boolean {
  const { pathname } = useLocation()
  const here = routeAgentId(pathname)
  const pending = useInboxPending().data
  return (pending?.questions ?? []).some((item) => item.message.task !== null || item.message.from.kind !== 'agent' || item.message.from.id !== here)
}

// Puts a page's content in the bar; returns how to take it out again.
export function enterBar(id: string, priority: number) {
  entries = [...entries, { id, priority, seq: ++seq }]
  emit()
  return () => {
    entries = entries.filter((entry) => entry.id !== id)
    emit()
  }
}
