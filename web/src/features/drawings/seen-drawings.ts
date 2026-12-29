import type { Schemas } from '@/api/client'

export const SEEN_DRAWINGS_KEY = 'loop-now.seen-drawings'

type Changed = Pick<Schemas['Drawing'], 'id' | 'updatedAt' | 'updatedBy'>

function read(): Record<string, string> | null {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(SEEN_DRAWINGS_KEY) ?? 'null')
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, string>) : null
  } catch {
    return null
  }
}

// Which drawings the person has looked at, and as of which change (Drawing.updatedAt, so no clock of this computer is involved). Each
// browser keeps its own. The first list a browser ever gets counts as looked at: only what comes after it is news.
export function createSeenDrawings() {
  let seen = read()
  let present: ReadonlySet<string> | null = null
  const listeners = new Set<() => void>()
  const tell = () => listeners.forEach((listener) => listener())
  const write = (next: Record<string, string>) => {
    seen = next
    try {
      window.localStorage.setItem(SEEN_DRAWINGS_KEY, JSON.stringify(next))
    } catch {
      // Without storage it holds until the page is left.
    }
    tell()
  }
  window.addEventListener('storage', (event) => {
    if (event.key !== SEEN_DRAWINGS_KEY && event.key !== null) return
    seen = read() ?? {}
    tell()
  })
  return {
    // All drawings there are now.
    begin(drawings: readonly Pick<Changed, 'id' | 'updatedAt'>[]) {
      present = new Set(drawings.map(({ id }) => id))
      if (seen === null) write(Object.fromEntries(drawings.map(({ id, updatedAt }) => [id, updatedAt])))
    },
    look({ id, updatedAt }: Pick<Changed, 'id' | 'updatedAt'>) {
      if (seen?.[id] === updatedAt) return
      write({ ...Object.fromEntries(Object.entries(seen ?? {}).filter(([other]) => present?.has(other) ?? true)), [id]: updatedAt })
    },
    unseen: ({ id, updatedAt, updatedBy }: Changed) => seen !== null && updatedBy.kind === 'agent' && seen[id] !== updatedAt,
    // Another one after every change, for useSyncExternalStore.
    state: () => seen,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export const seenDrawings = createSeenDrawings()
