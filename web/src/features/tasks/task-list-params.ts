import type { Schemas } from '@/api/client'
import type { TaskListQuery } from '@/api/tasks'

// The status tabs: In progress covers preparing, running and waiting for a reply. The phone shell adds Needs you (the tasks waiting
// for a reply) right after All.
export type TaskTab = 'all' | 'waiting' | 'active' | 'blocked' | 'completed' | 'cancelled'
export const TASK_TABS: TaskTab[] = ['all', 'active', 'blocked', 'completed', 'cancelled']
export const PHONE_TASK_TABS: TaskTab[] = ['all', 'waiting', 'active', 'blocked', 'completed', 'cancelled']
export type TaskSortKey = 'updated' | 'created' | 'number'
export type TaskOrder = 'desc' | 'asc'
// The sort menu: each entry is a sort key and a direction.
export const TASK_SORTS = ['updated-desc', 'updated-asc', 'created-desc', 'created-asc', 'number-desc', 'number-asc'] as const
export type TaskSortOption = (typeof TASK_SORTS)[number]

export const TASK_PAGE_SIZE = 50
const MAX_PAGE = 100000

// What the task list shows, as kept in the URL query: the status tab, the project (by name, on the all-projects page), the
// responsible Agent (by id), the search text, the order and the page.
export interface TaskListState {
  status: TaskTab
  project: string
  agent: string
  q: string
  sort: TaskSortKey
  order: TaskOrder
  page: number
}

export const DEFAULT_TASK_LIST: TaskListState = { status: 'all', project: '', agent: '', q: '', sort: 'updated', order: 'desc', page: 1 }

const KEYS = ['status', 'project', 'agent', 'q', 'sort', 'order', 'page'] as const

const ACTIVE: Schemas['TaskStatus'][] = ['preparing', 'running', 'waiting']

const oneOf = <T extends string>(values: readonly T[], value: string | null, fallback: T): T =>
  values.includes(value as T) ? (value as T) : fallback

// Reads the list state from the URL query; values it does not know fall back to the defaults.
export function readTaskListState(params: URLSearchParams): TaskListState {
  const page = Number(params.get('page'))
  return {
    status: oneOf(PHONE_TASK_TABS, params.get('status'), 'all'),
    project: params.get('project') ?? '',
    agent: params.get('agent') ?? '',
    q: params.get('q') ?? '',
    sort: oneOf(['updated', 'created', 'number'], params.get('sort'), 'updated'),
    order: oneOf(['desc', 'asc'], params.get('order'), 'desc'),
    page: Number.isInteger(page) && page >= 1 ? Math.min(page, MAX_PAGE) : 1,
  }
}

// Writes the list state into the URL query, leaving out what equals the defaults and keeping other parameters.
export function writeTaskListState(state: TaskListState, previous?: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(previous)
  for (const key of KEYS) next.delete(key)
  for (const key of KEYS) {
    const value = String(state[key])
    if (value !== String(DEFAULT_TASK_LIST[key])) next.set(key, value)
  }
  return next
}

// Needs you is not a status: the list reads every task, and the phone list shows the ones waiting for the person (see needs-you.ts).
export function statusesOf(tab: TaskTab): Schemas['TaskStatus'][] | undefined {
  if (tab === 'all' || tab === 'waiting') return undefined
  return tab === 'active' ? ACTIVE : [tab]
}

// The exact number of tasks behind a tab, from the counts of the list (which ignore the status filter).
export function tabCount(tab: TaskTab, counts: Schemas['TaskStatusCounts']): number {
  const statuses = statusesOf(tab) ?? (Object.keys(counts) as Schemas['TaskStatus'][])
  return statuses.reduce((sum, status) => sum + counts[status], 0)
}

// The listTasks query for the state; projectId is the project the list is limited to, if any.
export function taskListQuery(state: TaskListState, projectId: string | undefined): TaskListQuery {
  const q = state.q.trim()
  const status = statusesOf(state.status)
  return {
    ...(projectId ? { projectId } : {}),
    ...(status ? { status } : {}),
    ...(state.agent ? { agentId: state.agent } : {}),
    ...(q ? { q } : {}),
    sort: state.sort,
    order: state.order,
    page: state.page,
    pageSize: TASK_PAGE_SIZE,
  }
}

// The page numbers to show: every page when there are at most seven, else the first, the last and the current page with
// its neighbours, a gap standing for the pages left out (a gap of one page shows that page instead).
export function pageWindow(current: number, pages: number): (number | 'gap')[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1)
  const shown = new Set([1, pages, current - 1, current, current + 1].filter((p) => p >= 1 && p <= pages))
  const sorted = [...shown].sort((a, b) => a - b)
  const out: (number | 'gap')[] = []
  for (const page of sorted) {
    const last = out[out.length - 1]
    if (typeof last === 'number' && page - last === 2) out.push(last + 1)
    else if (typeof last === 'number' && page - last > 2) out.push('gap')
    out.push(page)
  }
  return out
}
