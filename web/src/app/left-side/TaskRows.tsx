import type { Ref } from 'react'
import { Link } from 'react-router'
import type { Schemas } from '@/api/client'
import { tasksPath } from '@/api/tasks'
import { t } from '@/i18n'
import { taskRowState, type UnreadNote } from './row-state'
import { sideRowClass, taskStatusLabel } from './side-row'
import { RowEnd, RowStatus, RowText } from './SideRow'
import { StepRing } from './StepRing'

const text = t.leftSide
const SHOWN = 5

// The tasks under way in a project, before its Agents: the steps as a ring, who does which, and how long ago it was created. The rest are
// on the project's tasks page.
export function TaskRows({
  project,
  tasks,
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
  const shown = tasks.slice(0, SHOWN)
  const more = tasks.length - shown.length
  return (
    <ul aria-label={text.task.list(project.name)}>
      {shown.map((task) => {
        const state = taskRowState(task, nameOf, asking.has(task.id), unread.get(task.id))
        const title = text.task.label(task.number, task.title)
        const current = task.id === currentTaskId
        const status = taskStatusLabel(state, now)
        const done = task.steps.filter((step) => step.state === 'done').length
        return (
          <li key={task.id} className="min-w-0">
            <Link
              ref={current ? rowRef : undefined}
              to={`${tasksPath(project.name)}/${task.id}`}
              onClick={onSelect}
              aria-current={current ? 'page' : undefined}
              aria-label={[title, status, state.line !== text.task.status[state.tone] && state.line, task.steps.length > 0 && text.task.steps(done, task.steps.length)].filter(Boolean).join(' · ')}
              data-tone={state.tone}
              className={sideRowClass(current)}
            >
              <StepRing steps={task.steps} tone={state.tone} />
              <RowText title={<span title={title} className="min-w-0 truncate">{title}</span>} line={state.line} tone={state.tone === 'rest' ? 'busy' : state.tone} current={current} />
              <RowEnd>
                <RowStatus state={state} now={now} label={status} quiet={state.tone === 'wait'} />
              </RowEnd>
            </Link>
          </li>
        )
      })}
      {more > 0 && (
        <li>
          <Link
            to={tasksPath(project.name)}
            onClick={onSelect}
            className="flex h-8 items-center rounded-[8px] pr-2 pl-[52px] text-[12px] text-sidebar-muted outline-none hover:bg-sidebar-hover hover:text-sidebar-fg focus-visible:shadow-focus"
          >
            {text.task.more(more)}
          </Link>
        </li>
      )}
    </ul>
  )
}
