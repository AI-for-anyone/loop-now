// Persisted expanded project IDs for the Codex-style sidebar tree.
// Returns null when nothing has been stored yet so first load can default to expanding only the current page's project.
export const SIDEBAR_EXPANDED_PROJECTS_KEY = 'loop-now.sidebar-expanded-projects'

export function readExpandedProjects(): string[] | null {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_EXPANDED_PROJECTS_KEY)
    if (raw === null) return null
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    return parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    return null
  }
}

export function writeExpandedProjects(ids: readonly string[]): void {
  try {
    window.localStorage.setItem(SIDEBAR_EXPANDED_PROJECTS_KEY, JSON.stringify([...new Set(ids)]))
  } catch {
    // When browser storage is unavailable, expand state still works for the current session.
  }
}
