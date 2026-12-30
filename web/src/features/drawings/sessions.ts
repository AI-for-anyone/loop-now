import { useCallback, useSyncExternalStore } from 'react'
import { inDesktopWindow } from '@/features/desktop/desktop'
import { DrawingSession, type DrawingSessionState } from './session'

// The drawings that are open in this window, or were and are still being saved.
const sessions = new Map<string, { session: DrawingSession; users: number }>()

export function openSession(drawingId: string): DrawingSession {
  let entry = sessions.get(drawingId)
  if (!entry || entry.session.isStopped) {
    entry = { session: new DrawingSession(drawingId), users: 0 }
    sessions.set(drawingId, entry)
  } else if (entry.users === 0) entry.session.reopen()
  entry.users++
  return entry.session
}

export function closeSession(session: DrawingSession) {
  const entry = sessions.get(session.id)
  if (entry?.session !== session || --entry.users > 0) return
  session.close()
  if (session.isStopped) sessions.delete(session.id)
}

export function flushDrawing(drawingId: string) {
  sessions.get(drawingId)?.session.flush()
}

const live = () => [...sessions.values()].map(({ session }) => session).filter((session) => !session.isStopped)

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (event) => {
    // Every drawing is asked: each sends what it can. The desktop app has no question to show, a refusal would only keep its window open.
    const unsaved = live().filter((session) => session.flushBeforeUnload())
    if (unsaved.length > 0 && !inDesktopWindow()) event.preventDefault()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') live().forEach((session) => session.flush())
  })
}

const loading: DrawingSessionState = { phase: 'loading', drawing: null, content: null, agentsDrawing: [], save: 'ok' }

// The session of a drawing for as long as a component shows it.
export function useDrawingSession(drawingId: string): { session: DrawingSession | null; state: DrawingSessionState } {
  const subscribe = useCallback(
    (listener: () => void) => {
      const session = openSession(drawingId)
      const unsubscribe = session.subscribe(listener)
      return () => {
        unsubscribe()
        closeSession(session)
      }
    },
    [drawingId],
  )
  const session = useSyncExternalStore(subscribe, () => sessions.get(drawingId)?.session ?? null)
  const state = useSyncExternalStore(subscribe, () => sessions.get(drawingId)?.session.getState() ?? loading)
  return { session, state }
}
