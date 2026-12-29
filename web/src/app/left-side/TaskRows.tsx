import type { Ref } from 'react'
import { Link } from 'react-router'
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { tasksPath } from '@/api/tasks'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { taskRowState, type UnreadNote } from './row-state'
import { sideRowClass, taskStatusLabel, treeItemClass, treeListClass } from './side-row'
import { RowName, RowStatus } from './SideRow'
import { StepRing } from './StepRing'

const text = t.leftSide
export const TASKS_SHOWN = 5

const AlarmDot = ({ tone }: { tone: 'wait' | 'failed' }) => (
  <span aria-hidden="true" data-dot={tone} className={cn('size-2 shrink-0 rounded-full', tone === 'wait' ? 'bg-attention-dot' : 'bg-red-text')} />
)

// The tasks under way in a project, before its Agents: a line that folds them, then a row for each with its steps as a ring. Folded, the
// line shows a dot when one of them waits for the person or is blocked. More than a few are on the project's tasks page.
export function TaskRows({
  project,
  tasks,
  folded,
  last,
  onFold,
  nameOf,
  asking,
  unread,
  now,
  currentTaskId,
  rowRef,
  onSelect,
}: {
  project: Schemas['Project']
  tasks: Schemas['TaskSummary'][]
  folded: boolean
  // Nothing of the project comes after them: the line of the tree ends here.
  last: boolean
  onFold: (projectId: string) => void
  nameOf: (agentId: string) => string | undefined
  // Tasks a question or an approval of waits for the person.
  asking: ReadonlySet<string>
  unread: ReadonlyMap<string, UnreadNote>
  now: number
  currentTaskId: string | null
  rowRef: Ref<HTMLAnchorElement>
  onSelect?: () => void
}) {
  if (tasks.length === 0) return null
  const rows = tasks.map((task) => ({ task, state: taskRowState(task, nameOf, asking.has(task.id), unread.get(task.id)) }))
  const shown = rows.slice(0, TASKS_SHOWN)
  const more = tasks.length - shown.length
  // What the rows that are not shown have to say: one of them waits for the person, or is stuck.
  const alarmOf = (unseen: typeof rows) => (['wait', 'failed'] as const).find((tone) => unseen.some(({ state }) => state.tone === tone))
  const alarm = folded ? alarmOf(rows) : undefined
  const alarmInMore = alarmOf(rows.slice(TASKS_SHOWN))
  const Chevron = folded ? ChevronRightIcon : ChevronDownIcon
  return (
    <div className={treeListClass}>
      <div className={treeItemClass(last)}>
        <button
          type="button"
          aria-expanded={!folded}
          aria-label={[text.task.list(project.name), tasks.length, alarm && text.task.status[alarm]].filter(Boolean).join(' · ')}
          data-tasks-fold
          onClick={() => onFold(project.id)}
          className={cn(sideRowClass(false), 'text-[12px] leading-4 text-sidebar-group hover:text-sidebar-fg')}
        >
          <Chevron aria-hidden="true" className="size-3.5 justify-self-center" strokeWidth={2} />
          <span className="truncate">{text.task.heading}</span>
          <span aria-hidden="true" className="flex items-center gap-2">
            {alarm && <AlarmDot tone={alarm} />}
            <span className="min-w-4 text-center tabular-nums">{tasks.length}</span>
          </span>
        </button>
        {!folded && (
          <ul aria-label={text.task.list(project.name)} className={treeListClass}>
            {shown.map(({ task, state }, index) => {
              const title = text.task.label(task.number, task.title)
              const current = task.id === currentTaskId
              const status = taskStatusLabel(state, now)
              const done = task.steps.filter((step) => step.state === 'done').length
              const words = [title, status, state.line !== text.task.status[state.tone] && state.line, task.steps.length > 0 && text.task.steps(done, task.steps.length)].filter(Boolean)
              return (
                <li key={task.id} className={treeItemClass(index === shown.length - 1 && more === 0)}>
                  <Link
                    ref={current ? rowRef : undefined}
                    to={`${tasksPath(project.name)}/${task.id}`}
                    onClick={onSelect}
                    aria-current={current ? 'page' : undefined}
                    aria-label={words.join(' · ')}
                    title={words.join('\n')}
                    data-tone={state.tone}
                    className={sideRowClass(current)}
                  >
                    <StepRing steps={task.steps} tone={state.tone} />
                    <RowName tone={state.tone} current>
                      <span className="min-w-0 truncate">{title}</span>
                    </RowName>
                    <RowStatus state={state.tone === 'busy' ? { ...state, tone: 'rest' } : state} rest={task.steps.length > 0 && `${done}/${task.steps.length}`} />
                  </Link>
                </li>
              )
            })}
            {more > 0 && (
              <li className={treeItemClass(true)}>
                <Link
                  to={tasksPath(project.name)}
                  onClick={onSelect}
                  aria-label={[text.task.more(more), alarmInMore && text.task.status[alarmInMore]].filter(Boolean).join(' · ')}
                  className="flex h-8 items-center justify-between gap-2 rounded-[8px] pr-3 pl-[34px] text-[12px] text-sidebar-group outline-none hover:bg-sidebar-hover hover:text-sidebar-fg focus-visible:shadow-focus"
                >
                  <span className="truncate">{text.task.more(more)}</span>
                  {alarmInMore && <AlarmDot tone={alarmInMore} />}
                </Link>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  )
}
