import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import type { RowState, TaskRowState } from './row-state'

const text = t.leftSide

// A row of the left side: a 32 px mark, two lines of text, and a column at the right; every row is 48 px high and every name starts on the
// same line. What is selected is lighter, not colored.
export const sideRowClass = (current: boolean, inset = 'px-2') =>
  cn(
    'grid h-12 w-full min-w-0 cursor-pointer grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-x-3 rounded-[8px] text-left outline-none focus-visible:shadow-focus',
    inset,
    current ? 'bg-sidebar-active-bg [box-shadow:inset_0_0_0_1px_var(--sheet-edge)]' : 'hover:bg-sidebar-hover',
  )

// How long something waits or runs, or when it happened; null when the row shows no time.
export function statusTime({ tone, at }: RowState, now: number): string | null {
  if (at === null) return null
  return tone === 'wait' ? text.since(Math.max(0, now - Date.parse(at))) : text.when(at, now)
}

// An Agent's status in words, for screen readers and tooltips.
export function statusLabel(state: RowState, now: number, count = 0): string {
  const time = statusTime(state, now)
  if (state.tone === 'background') return t.background.listTitle(count)
  if (state.tone === 'rest') return time ? text.status.ago(time) : ''
  return [text.status[state.tone], time].filter(Boolean).join(' ')
}

// A task's: its time is when it was created, and nobody has to see it, so it has words of its own.
export function taskStatusLabel(state: TaskRowState, now: number): string {
  const time = statusTime(state, now)
  return [text.task.status[state.tone], time && text.task.created(time)].filter(Boolean).join(' · ')
}
