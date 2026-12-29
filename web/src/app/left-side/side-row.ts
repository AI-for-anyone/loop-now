import { t } from '@/i18n'
import { navRowClass } from '@/lib/nav-row'
import { cn } from '@/lib/utils'
import type { RowState, TaskRowState } from './row-state'

const text = t.leftSide

// The left side is a tree. A heading (a project, what waits, the platform) starts at the edge: a 16 px mark, then its name. What belongs
// to it hangs on a line under that mark: a 20 px mark, its name, and one status at the right. Every row is 32 px high.
export const headingClass = 'grid h-8 w-full min-w-0 grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-1 rounded-[8px] px-2 text-[13px] leading-5 font-semibold text-sidebar-fg'

export const sideRowClass = (current: boolean) =>
  cn(
    'grid h-8 w-full min-w-0 cursor-pointer grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-x-2 rounded-[8px] pr-2 pl-1.5 text-left outline-none focus-visible:shadow-focus',
    current ? 'bg-sidebar-active-bg' : 'hover:bg-sidebar-hover',
  )

// The lines of the tree. treeListClass: the rows under a heading or under another row, whose line stands under the middle of its mark.
// treeItemClass: one of them, with the piece of the line at its left; the last one ends the line with a corner.
export const treeListClass = 'relative ml-[22px]'
export const treeItemClass = (last: boolean) =>
  cn(
    'relative min-w-0 before:pointer-events-none before:absolute before:top-0 before:-left-1.5 before:h-4 before:w-1.5 before:rounded-bl-[5px] before:border-b before:border-l before:border-tree-line',
    !last && 'after:pointer-events-none after:absolute after:top-0 after:-left-1.5 after:h-full after:w-px after:bg-tree-line',
  )

// How many tasks or drawings of a project are shown before the rest stands behind one more row.
export const ROWS_SHOWN = 5

// The tasks and drawings in the phone's drawer, whose rows are as high as a finger needs them. phoneLineClass: the line that folds them.
// phoneMoreClass: the row for the rest, its words under the names of the others.
export const phoneLineClass = 'flex h-11 w-full min-w-0 cursor-pointer items-center gap-2 rounded-ticket px-2 text-left text-[13px] text-sidebar-group outline-none focus-visible:shadow-focus'
export const phoneRowClass = (current: boolean) => cn(navRowClass(current), 'h-11 rounded-ticket text-[15px]')
export const phoneMoreClass = cn(phoneLineClass, 'pl-[41px]')

// How long something waits, or when it happened; null when there is no time to tell.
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
