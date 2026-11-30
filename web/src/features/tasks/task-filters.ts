import type { Schemas } from '@/api/client'

export type TaskFilter = 'all' | 'active' | 'blocked' | 'completed'

// Status filters: In progress covers preparing, running and waiting for reply; cancelled tasks appear only under All.
export const TASK_FILTERS: TaskFilter[] = ['all', 'active', 'blocked', 'completed']

const ACTIVE: Schemas['TaskStatus'][] = ['preparing', 'running', 'waiting']

export const inTaskFilter = (filter: TaskFilter, task: Schemas['TaskSummary']) =>
  filter === 'all' ? true : filter === 'active' ? ACTIVE.includes(task.status) : task.status === filter

// Shared desktop table grid tracks so header and rows stay aligned across all desktop widths.
export const TASK_GRID = 'sm:grid sm:grid-cols-[48px_minmax(0,1fr)_96px_116px_136px_84px] sm:items-center sm:gap-x-4'
