import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { ApiError, type Schemas } from '@/api/client'
import { consoleKeys, useInboxPending } from '@/api/console-inbox'
import { useProjects } from '@/api/queries'
import { taskKeys, tasksPath, useTask } from '@/api/tasks'
import { taskRowState, type TaskRowState } from '@/app/left-side/row-state'
import { AlarmDot } from '@/app/left-side/SideRow'
import { StepRing } from '@/app/left-side/StepRing'
import { Button } from '@/components/ui/button'
import { config } from '@/config'
import { t } from '@/i18n'
import { drawingText } from '@/i18n/drawing-parts'
import { cn } from '@/lib/utils'

const text = drawingText.task
const words = t.leftSide.task

// How a task stands, as its row on the left side says it; one that has ended has no row there.
function standing({ task, nodes }: Schemas['TaskDetail'], asks: boolean): { tone: TaskRowState['tone']; line: string } {
  if (task.status === 'completed' || task.status === 'cancelled') return { tone: 'rest', line: t.tasks.statuses[task.status] }
  const { tone, line } = taskRowState(task, (agentId) => nodes.find((node) => node.agentId === agentId)?.agentName, asks)
  return { tone, line: tone === 'failed' && line !== words.blocked ? `${words.blocked} · ${line}` : line }
}

// Which task the chosen card is of, with its whole title, how it stands now, and the way to it. changedAt: another one whenever Loop Now
// changed the drawing, which it does when a task goes on.
export function TaskSlip({ taskId, changedAt }: { taskId: string; changedAt?: string }) {
  const client = useQueryClient()
  const { data, error } = useTask(taskId)
  const asks = useInboxPending().data?.questions.some(({ message }) => message.task?.taskId === taskId) ?? false
  const project = useProjects().data?.projects.find(({ id }) => id === data?.task.projectId)

  const known = useRef(changedAt)
  useEffect(() => {
    const read = () => {
      void client.invalidateQueries({ queryKey: taskKeys.detail(taskId), exact: true })
      void client.invalidateQueries({ queryKey: consoleKeys.pending })
    }
    if (known.current !== changedAt) read()
    known.current = changedAt
    // A card in another drawing, or a page without the console around it, hears of nothing.
    const timer = setInterval(read, config.agentListPollMs)
    return () => clearInterval(timer)
  }, [client, taskId, changedAt])

  const gone = error instanceof ApiError && error.status === 404
  if (!gone && !data) return null
  const state = data && standing(data, asks)
  const steps = data?.task.steps ?? []
  const done = steps.filter((step) => step.state === 'done').length
  return (
    <section
      aria-label={text.label}
      data-task-slip={gone ? 'gone' : state?.tone}
      className="pointer-events-auto flex max-w-[560px] min-w-0 items-center gap-3 rounded-card border border-hairline bg-surface-float py-2 pr-2 pl-3 text-ink shadow-surface"
    >
      {gone || !data || !state ? (
        <p className="py-1 pr-1 text-[13px] leading-5 text-ink-500">{text.gone}</p>
      ) : (
        <>
          <StepRing steps={data.task.status === 'completed' ? steps.map((step) => ({ ...step, state: 'done' })) : steps} tone={state.tone} />
          <div className="min-w-0">
            <p className="text-[13px] leading-5 font-medium [overflow-wrap:anywhere]">{words.label(data.task.number, data.task.title)}</p>
            <p className={cn('flex min-w-0 items-baseline gap-1.5 text-[12px] leading-4 text-ink-500', state.tone === 'wait' && 'text-attention-text', state.tone === 'failed' && 'text-red-text')}>
              {(state.tone === 'wait' || state.tone === 'failed') && <AlarmDot tone={state.tone} className="mt-1 self-start" />}
              {data.task.endedAt === null && steps.length > 0 && (
                <span title={words.steps(done, steps.length)} className="shrink-0 tabular-nums">
                  {done}/{steps.length}
                </span>
              )}
              <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]" title={state.line}>
                {state.line}
              </span>
            </p>
          </div>
          {project && (
            <Button asChild size="sm" variant="secondary" className="shrink-0">
              <Link to={`${tasksPath(project.name)}/${taskId}`}>{t.leftSide.ask.openTask}</Link>
            </Button>
          )}
        </>
      )}
    </section>
  )
}
