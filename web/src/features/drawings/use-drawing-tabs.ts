import { moveItem } from '@/lib/tab-drag'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { drawingPath, type Drawing } from '@/api/drawings'

const key = 'loop-now.drawing-tabs.v1'

interface Tabs {
  ids: string[]
  lastProjectId: string | null
}

function read(store: 'sessionStorage' | 'localStorage'): Tabs | null {
  try {
    const tabs = JSON.parse(window[store].getItem(key) ?? 'null')
    if (!Array.isArray(tabs?.ids) || !tabs.ids.every((id: unknown) => typeof id === 'string' && id)) return null
    return { ids: [...new Set<string>(tabs.ids)], lastProjectId: typeof tabs.lastProjectId === 'string' ? tabs.lastProjectId : null }
  } catch {
    return null
  }
}

const append = (ids: string[], id: string) => (ids.includes(id) ? ids : [...ids, id])

// The URL decides which drawing is shown, including on Back and Forward. A new browser tab starts with the last window's tabs.
export function useDrawingTabs(activeId: string | undefined, drawings: readonly Drawing[] | undefined, projectId: string | undefined) {
  const navigate = useNavigate()
  const [tabs, setTabs] = useState<Tabs>(() => read('sessionStorage') ?? read('localStorage') ?? { ids: [], lastProjectId: null })
  const [lastId, setLastId] = useState(activeId)
  const [previous, setPrevious] = useState({ activeId: undefined as string | undefined, drawings: undefined as readonly Drawing[] | undefined })

  // Keep a deleted drawing while it is still on screen: the person can bring it back there.
  if (activeId !== previous.activeId || drawings !== previous.drawings) {
    setPrevious({ activeId, drawings })
    if (activeId) setLastId(activeId)
    const present = drawings && new Set(drawings.map(({ id }) => id))
    const kept = present ? tabs.ids.filter((id) => id === activeId || present.has(id)) : tabs.ids
    const ids = activeId ? append(kept, activeId) : kept
    if (kept.length !== tabs.ids.length || ids !== kept) setTabs({ ...tabs, ids })
  }
  const lastProjectId = projectId ?? tabs.lastProjectId
  if (lastProjectId !== tabs.lastProjectId) setTabs((current) => ({ ...current, lastProjectId }))

  useEffect(() => {
    for (const store of ['sessionStorage', 'localStorage'] as const) {
      try {
        window[store].setItem(key, JSON.stringify(tabs))
      } catch {
        // Keep the tabs for this page even when browser storage is unavailable.
      }
    }
  }, [tabs])

  const open = (id: string) => {
    // Several imports can finish together, before the router shows any one of them.
    setTabs((current) => ({ ...current, ids: append(current.ids, id) }))
    void navigate(drawingPath(id))
  }
  const overview = () => void navigate('/drawings')
  const toggle = () => {
    if (activeId) return overview()
    const id = lastId && tabs.ids.includes(lastId) ? lastId : tabs.ids[0]
    if (id) open(id)
  }
  const close = (id: string) => {
    const ids = tabs.ids.filter((other) => other !== id)
    setTabs({ ...tabs, ids })
    if (id === activeId) {
      const next = ids[tabs.ids.indexOf(id)] ?? ids.at(-1)
      void navigate(next ? drawingPath(next) : '/drawings', { replace: true })
    }
  }
  const move = (from: number, to: number) => {
    setTabs((current) => ({ ...current, ids: moveItem(current.ids, from, to) }))
  }
  return { ids: tabs.ids, lastProjectId, activeId, move, open, close, overview, toggle }
}

export type DrawingTabs = ReturnType<typeof useDrawingTabs>
