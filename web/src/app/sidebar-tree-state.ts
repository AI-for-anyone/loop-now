import { readIds, writeIds } from '@/lib/stored-ids'

// Persisted expanded project IDs for the Codex-style sidebar tree.
// Returns null when nothing has been stored yet so first load can default to expanding only the current page's project.
export const SIDEBAR_EXPANDED_PROJECTS_KEY = 'loop-now.sidebar-expanded-projects'

// The projects whose tasks are folded away while the project itself is open.
export const SIDEBAR_FOLDED_TASKS_KEY = 'loop-now.sidebar-folded-tasks'

export const readExpandedProjects = () => readIds(SIDEBAR_EXPANDED_PROJECTS_KEY)
export const writeExpandedProjects = (ids: readonly string[]) => writeIds(SIDEBAR_EXPANDED_PROJECTS_KEY, ids)
export const readFoldedTasks = () => readIds(SIDEBAR_FOLDED_TASKS_KEY) ?? []
export const writeFoldedTasks = (ids: readonly string[]) => writeIds(SIDEBAR_FOLDED_TASKS_KEY, ids)
