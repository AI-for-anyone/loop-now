import { readIds, writeIds } from '@/lib/stored-ids'

// Persisted expanded project IDs for the Codex-style sidebar tree.
// Returns null when nothing has been stored yet so first load can default to expanding only the current page's project.
export const SIDEBAR_EXPANDED_PROJECTS_KEY = 'loop-now.sidebar-expanded-projects'

// The projects whose tasks are folded away while the project itself is open.
export const SIDEBAR_FOLDED_TASKS_KEY = 'loop-now.sidebar-folded-tasks'

// The projects whose tasks are shown on a phone, where they start folded away.
export const PHONE_OPEN_TASKS_KEY = 'loop-now.phone-open-tasks'

// The projects whose drawings are shown while the project itself is open.
export const SIDEBAR_OPEN_DRAWINGS_KEY = 'loop-now.sidebar-open-drawings'

export const readExpandedProjects = () => readIds(SIDEBAR_EXPANDED_PROJECTS_KEY)
export const writeExpandedProjects = (ids: readonly string[]) => writeIds(SIDEBAR_EXPANDED_PROJECTS_KEY, ids)
export const readFoldedTasks = () => readIds(SIDEBAR_FOLDED_TASKS_KEY) ?? []
export const writeFoldedTasks = (ids: readonly string[]) => writeIds(SIDEBAR_FOLDED_TASKS_KEY, ids)
export const readOpenTasks = () => readIds(PHONE_OPEN_TASKS_KEY) ?? []
export const writeOpenTasks = (ids: readonly string[]) => writeIds(PHONE_OPEN_TASKS_KEY, ids)
export const readOpenDrawings = () => readIds(SIDEBAR_OPEN_DRAWINGS_KEY) ?? []
export const writeOpenDrawings = (ids: readonly string[]) => writeIds(SIDEBAR_OPEN_DRAWINGS_KEY, ids)
