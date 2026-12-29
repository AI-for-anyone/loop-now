// Lists of ids kept in this browser, such as what the person has opened or folded. null: nothing (readable) is stored.
export function readIds(key: string): string[] | null {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === null) return null
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    return parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    return null
  }
}

export function writeIds(key: string, ids: readonly string[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify([...new Set(ids)]))
  } catch {
    // When browser storage is unavailable, what the caller holds still works until the page is left.
  }
}
