import type { Ref } from 'react'
import { Link } from 'react-router'
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { tasksPath } from '@/api/tasks'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { PhoneFold } from './PhoneFold'
import { taskRowState, type TaskRowState, type UnreadNote } from './row-state'
import { phoneMoreClass, phoneRowClass, ROWS_SHOWN, sideRowClass, taskStatusLabel, treeItemClass, treeListClass } from './side-row'
import { AlarmDot, RowName, RowStatus, type Alarm } from './SideRow'
import { StepRing } from './StepRing'

const text = t.leftSide

interface TaskRowsProps {
  project: Schemas['Project']
  tasks: Schemas['TaskSummary'][]
  nameOf: (agentId: string) => string | undefined
  // Tasks a question or an approval of waits for the person.
  asking: ReadonlySet<string>
  unread: ReadonlyMap<string, UnreadNote>
  now: number
  currentTaskId: string | null
  rowRef: Ref<HTMLAnchorElement>
  onSelect?: () => void
}

// The tasks that have a row, how many have none, and what those that are not shown have to say.
function rowsOf({ tasks, nameOf, asking, unread }: TaskRowsProps, folded: boolean) {
  const rows = tasks.map((task) => ({ task, state: taskRowState(task, nameOf, asking.has(task.id), unread.get(task.id)) }))
  const alarmOf = (unseen: typeof rows) => (['wait', 'failed'] as const).find((tone) => unseen.some(({ state }) => state.tone === tone))
  const shown = rows.slice(0, ROWS_SHOWN)
  return { shown, more: rows.length - shown.length, alarm: folded ? alarmOf(rows) : undefined, alarmInMore: alarmOf(rows.slice(ROWS_SHOWN)) }
}

// The tasks under way in a project, before its drawings and its Agents: a line that folds them, then a row for each with its steps as a
// ring. Folded, the line shows a dot when one of them waits for the person or is blocked. More than a few are on the project's tasks page.
export function TaskRows({
  folded,
  last,
  onFold,
  ...props
}: TaskRowsProps & {
  folded: boolean
  // Nothing of the project comes after them: the line of the tree ends here.
  last: boolean
  onFold: (projectId: string) => void
}) {
  const { project, tasks } = props
  if (tasks.length === 0) return null
  const { shown, more, alarm, alarmInMore } = rowsOf(props, folded)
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
            {shown.map((row, index) => (
              <li key={row.task.id} className={treeItemClass(index === shown.length - 1 && more === 0)}>
                <TaskRow {...props} {...row} />
              </li>
            ))}
            {more > 0 && (
              <li className={treeItemClass(true)}>
                <MoreTasks {...props} more={more} alarm={alarmInMore} />
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  )
}

// The same in the phone's drawer, with its taller rows.
export function PhoneTaskRows({ open, onOpenChange, ...props }: TaskRowsProps & { open: boolean; onOpenChange: (projectId: string, open: boolean) => void }) {
  const { project, tasks } = props
  if (tasks.length === 0) return null
  const { shown, more, alarm, alarmInMore } = rowsOf(props, !open)
  return (
    <PhoneFold
      list={text.task.list(project.name)}
      heading={text.task.heading}
      count={tasks.length}
      mark={alarm && { dot: <AlarmDot tone={alarm} />, words: text.task.status[alarm] }}
      open={open}
      onOpenChange={(next) => onOpenChange(project.id, next)}
    >
      {shown.map((row) => (
        <li key={row.task.id} className="min-w-0">
          <TaskRow {...props} {...row} phone />
        </li>
      ))}
      {more > 0 && (
        <li>
          <MoreTasks {...props} more={more} alarm={alarmInMore} phone />
        </li>
      )}
    </PhoneFold>
  )
}

function TaskRow({ task, state, project, now, currentTaskId, rowRef, onSelect, phone = false }: TaskRowsProps & { task: Schemas['TaskSummary']; state: TaskRowState; phone?: boolean }) {
  const title = text.task.label(task.number, task.title)
  const current = task.id === currentTaskId
  const status = taskStatusLabel(state, now)
  const done = task.steps.filter((step) => step.state === 'done').length
  const words = [title, status, state.line !== text.task.status[state.tone] && state.line, task.steps.length > 0 && text.task.steps(done, task.steps.length)].filter(Boolean)
  const ring = <StepRing steps={task.steps} tone={state.tone} />
  const mark = <RowStatus state={state.tone === 'busy' ? { ...state, tone: 'rest' } : state} rest={task.steps.length > 0 && `${done}/${task.steps.length}`} />
  return (
    <Link
      ref={current ? rowRef : undefined}
      to={`${tasksPath(project.name)}/${task.id}`}
      onClick={onSelect}
      aria-current={current ? 'page' : undefined}
      aria-label={words.join(' · ')}
      title={words.join('\n')}
      data-tone={state.tone}
      className={phone ? phoneRowClass(current) : sideRowClass(current)}
    >
      {phone ? (
        <>
          <span className="grid w-6 shrink-0 place-items-center">{ring}</span>
          <span className={cn('min-w-0 flex-1 truncate text-sidebar-fg', state.tone === 'fresh' && 'font-semibold')}>{title}</span>
          <span className="grid min-w-[34px] place-items-center">{mark}</span>
        </>
      ) : (
        <>
          {ring}
          <RowName tone={state.tone} current>
            <span className="min-w-0 truncate">{title}</span>
          </RowName>
          {mark}
        </>
      )}
    </Link>
  )
}

function MoreTasks({ project, more, alarm, onSelect, phone = false }: Pick<TaskRowsProps, 'project' | 'onSelect'> & { more: number; alarm?: Alarm; phone?: boolean }) {
  return (
    <Link
      to={tasksPath(project.name)}
      onClick={onSelect}
      aria-label={[text.task.more(more), alarm && text.task.status[alarm]].filter(Boolean).join(' · ')}
      className={
        phone
          ? phoneMoreClass
          : 'flex h-8 items-center gap-2 rounded-[8px] pr-3 pl-[34px] text-[12px] text-sidebar-group outline-none hover:bg-sidebar-hover hover:text-sidebar-fg focus-visible:shadow-focus'
      }
    >
      <span className="min-w-0 flex-1 truncate">{text.task.more(more)}</span>
      {alarm && <AlarmDot tone={alarm} className={cn(phone && 'mr-3.5')} />}
    </Link>
  )
}
