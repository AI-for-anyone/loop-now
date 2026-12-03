import { BotIcon, CircleDashedIcon, LoaderCircleIcon, RotateCwIcon, SquareTerminalIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { ApiError, type Schemas } from '@/api/client'
import { ErrorAlert } from '@/components/ErrorAlert'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { describeError } from '@/lib/errors'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import { useQueueActions } from './queue-actions'
import { elapsedClock } from './time'

type Task = Schemas['BackgroundTask']

const KIND_ICON = { command: SquareTerminalIcon, subagent: BotIcon, other: CircleDashedIcon } satisfies Record<Task['kind'], unknown>

export function BackgroundKindIcon({ kind, className }: { kind: Task['kind']; className?: string }) {
  const Icon = KIND_ICON[kind] ?? CircleDashedIcon
  return <Icon aria-hidden="true" className={className} strokeWidth={2.4} />
}

// Where the reply that started a task is: a link to it in the conversation, with its number or its time.
export interface TaskOrigin {
  to: string
  label: string
  // Router state sent with the link.
  state?: unknown
}

// Stopping background tasks: one, or all of them. Each request carries an actionId; when its outcome is unknown, the button turns into a
// retry with the same actionId (as stopping a reply does).
export interface BackgroundStopper {
  stop: (taskId: string, actionId: string) => Promise<unknown>
  stopAll: (actionId: string) => Promise<unknown>
}

// The task (or every task) had already ended, which is what the person wanted. Other refusals (a task node that moved on: task_conflict)
// are said under the row.
const alreadyEnded = (error: unknown) => error instanceof ApiError && error.code === 'background_task_ended'

export type BackgroundStopControl = ReturnType<typeof useBackgroundStop>

function useBackgroundStop(stopper: BackgroundStopper) {
  const actions = useQueueActions()
  // Tasks whose stop was accepted; they show "Stopping..." until the running list drops them.
  const [requested, setRequested] = useState<ReadonlySet<string>>(() => new Set())
  const [errors, setErrors] = useState<Record<string, unknown>>({})
  const settle = (key: string, ids: string[], result: Awaited<ReturnType<typeof actions.run>>) => {
    if (!result) return
    const failed = !result.ok && !alreadyEnded(result.error)
    setErrors((old) => ({ ...old, [key]: failed ? result.error : undefined }))
    if (!failed) setRequested((old) => new Set([...old, ...ids]))
  }
  return {
    stop: async (taskId: string) => settle(taskId, [taskId], await actions.run(taskId, 'stop', (actionId) => stopper.stop(taskId, actionId))),
    stopAll: async (ids: string[]) => settle('all', ids, await actions.run('all', 'stop', (actionId) => stopper.stopAll(actionId))),
    stopping: (task: Task) => actions.pending.has(task.id) || actions.pending.has('all') || requested.has(task.id) || Boolean(task.stopRequestedAt),
    retry: (key: string) => actions.isUnknown(key, 'stop'),
    error: (key: string) => errors[key],
  }
}

// The running background tasks of an Agent (or of a task's node): what each one is, which reply started it, how long it has run, and Stop;
// Stop all below when there are several. Shown in the panel of the mark under the message box (an Agent's, or a task node's).
// control: the stop state, when it must outlive the list (the panel closes and opens again); otherwise the list keeps its own.
export function BackgroundTaskList({ tasks, stopper, origin, onNavigate, control: shared }: { tasks: Task[]; stopper: BackgroundStopper; origin?: (task: Task) => TaskOrigin | null; onNavigate?: () => void; control?: BackgroundStopControl }) {
  const now = useNow(1000, tasks.length > 0)
  const own = useBackgroundStop(stopper)
  const control = shared ?? own
  if (tasks.length === 0) return <p role="status" className="px-4 py-3 text-[13.5px] font-semibold text-ink-500">{t.background.allEnded}</p>
  const allError = control.error('all')
  return (
    <div className="flex min-w-0 flex-col">
      <ul aria-label={t.background.title} className="flex min-w-0 flex-col">
        {tasks.map((task) => {
          const from = origin?.(task) ?? null
          const stopping = control.stopping(task)
          const error = control.error(task.id)
          const clock = elapsedClock(now - Date.parse(task.startedAt))
          return (
            <li key={task.id} data-background-task={task.id} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 border-b border-hairline px-4 py-3 last:border-b-0">
              <span aria-hidden="true" className="mt-0.5 grid size-8 place-items-center rounded-[9px] border border-hairline bg-surface-subtle text-ink">
                <BackgroundKindIcon kind={task.kind} className="size-[17px]" />
              </span>
              <div className="flex min-w-0 flex-col gap-1">
                <p title={task.label} className="line-clamp-2 font-mono text-[13px] leading-[1.45] font-semibold [overflow-wrap:anywhere] text-ink">
                  {task.label}
                </p>
                <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12px] leading-5 text-ink-500">
                  <span className="font-medium">{t.background.kind[task.kind]}</span>
                  {from && (
                    <>
                      <span aria-hidden="true">{t.chat.metaSeparator}</span>
                      <Link to={from.to} state={from.state} onClick={onNavigate} aria-label={t.background.fromReplyLabel(from.label)} className="font-medium text-riso-blue underline decoration-[1.5px] underline-offset-[3px] hover:decoration-ink">
                        {from.label}
                      </Link>
                    </>
                  )}
                </p>
                {error !== undefined && (
                  <p role="alert" className="text-[12.5px] font-semibold text-red-text">
                    {describeError(error)}
                  </p>
                )}
              </div>
              <div className="flex flex-col items-end gap-1.5">
                <span className="inline-flex items-center gap-1.5 font-mono text-[14px] leading-5 font-semibold tabular-nums text-ink" title={t.background.elapsedLabel(clock)}>
                  <LoaderCircleIcon aria-hidden="true" className="riso-spin size-3.5 text-pink-text motion-reduce:animate-none" strokeWidth={2.6} />
                  <span className="sr-only">{t.background.elapsedLabel(clock)}</span>
                  <span aria-hidden="true">{clock}</span>
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="danger-outline"
                  // Stopping is a state of its own, not a greyed-out button: a dashed red pill with a spinner until the list drops the task.
                  className={cn('h-7 px-3 text-[12.5px]', stopping && 'border-dashed bg-tint-red disabled:opacity-100')}
                  disabled={stopping}
                  aria-label={stopping ? t.background.stopping : t.background.stopLabel(task.label)}
                  onClick={() => void control.stop(task.id)}
                >
                  {stopping && <LoaderCircleIcon aria-hidden="true" className="riso-spin size-3 motion-reduce:animate-none" strokeWidth={3} />}
                  {stopping ? t.background.stopping : control.retry(task.id) ? t.background.retryStop : t.background.stop}
                </Button>
              </div>
            </li>
          )
        })}
      </ul>
      {tasks.length > 1 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-hairline bg-tint-red/60 px-4 py-2.5">
          <Button type="button" size="xs" variant="destructive" className="h-8" disabled={tasks.every(control.stopping)} onClick={() => void control.stopAll(tasks.map((task) => task.id))}>
            {control.retry('all') ? t.background.retryStop : t.background.stopAll(tasks.length)}
          </Button>
          <span className="min-w-0 flex-1 text-[12px] leading-snug text-ink-700">{t.background.stopAllHint}</span>
          {allError !== undefined && <ErrorAlert error={allError} className="basis-full" />}
        </div>
      )}
    </div>
  )
}

// The mark in the composer bar right after the runner chip while background tasks run: a shell glyph and the count,
// opening the running task list above it.
// hint: what the list is about (by default, that the reply has ended and these still run).
// While the list is open it stays when the last task ends (it says they all ended, and focus is not lost); closed, the mark goes. Stopping
// is kept here, so a retry after an unknown outcome still repeats its actionId after the list was closed and opened again.
export function BackgroundTasksMark({ tasks, stopper, origin, hint, className }: { tasks: Task[]; stopper: BackgroundStopper; origin?: (task: Task) => TaskOrigin | null; hint?: string; className?: string }) {
  const [open, setOpen] = useState(false)
  const control = useBackgroundStop(stopper)
  const trigger = useRef<HTMLButtonElement>(null)
  // The focused Stop went with the last task: focus returns to the mark, which now says they all ended.
  const ended = open && tasks.length === 0
  useEffect(() => {
    if (ended && (document.activeElement === null || document.activeElement === document.body)) trigger.current?.focus()
  }, [ended])
  if (tasks.length === 0 && !open) return null
  const label = tasks.length > 0 ? t.background.markLabel(tasks.length) : t.background.allEnded
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger
        ref={trigger}
        type="button"
        data-background-mark
        aria-label={label}
        title={label}
        className={cn(
          'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-hairline-strong bg-surface-active px-2.5 font-mono text-[12px] font-semibold whitespace-nowrap text-ink transition-colors outline-none hover:bg-surface-hover focus-visible:shadow-focus aria-expanded:border-cta-bg aria-expanded:bg-cta-bg aria-expanded:text-cta-fg',
          className,
        )}
      >
        <SquareTerminalIcon aria-hidden="true" className="size-3.5" strokeWidth={2.2} />
        <span className="tabular-nums">{tasks.length}</span>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="top"
          align="start"
          sideOffset={10}
          collisionPadding={12}
          aria-label={t.background.title}
          // Going to a reply moves focus to its task in the conversation: it stays there instead of coming back to the mark.
          onCloseAutoFocus={(event) => {
            if (document.activeElement !== null && document.activeElement !== document.body) event.preventDefault()
          }}
          className="z-50 flex max-h-[min(520px,calc(100dvh-120px))] w-[min(440px,calc(100vw-24px))] flex-col overflow-hidden rounded-card border border-hairline-strong bg-surface-elevated text-ink shadow-floating outline-none"
        >
          <BackgroundPanelHead count={tasks.length} hint={hint} />
          <div className="min-h-0 flex-1 overflow-y-auto">
            <BackgroundTaskList tasks={tasks} stopper={stopper} origin={origin} onNavigate={() => setOpen(false)} control={control} />
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

export function BackgroundPanelHead({ count, hint = t.background.hint, children }: { count: number; hint?: string; children?: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 border-b border-hairline bg-surface-subtle px-4 py-2.5">
      <span className="font-display-cn text-[16px] leading-tight font-semibold">{t.background.title}</span>
      <span className="rounded-full bg-cta-bg px-2 text-[12px] leading-5 font-semibold text-cta-fg">{t.background.running(count)}</span>
      <span className="basis-full text-[12.5px] font-medium text-ink-500">{hint}</span>
      {children}
    </div>
  )
}

// Above the message box when a settings change takes effect with the next message, which restarts the CLI and so stops its running
// background tasks: said before the person sends it.
export function RestartNotice({ runtimeName, count }: { runtimeName: string; count: number }) {
  return (
    <p role="status" data-restart-notice className="flex min-w-0 items-start gap-2 rounded-ticket border border-red-text/30 bg-tint-red px-3 py-1.5 text-[13px] leading-snug font-medium text-red-text">
      <RotateCwIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" strokeWidth={2.5} />
      <span className="min-w-0">{t.background.restartWarning(runtimeName, count)}</span>
    </p>
  )
}

// The mark in lists (overview, project Agents) on an idle Agent whose background tasks still run: a small tag
// with the spinner, next to its idle state.
export function BackgroundCountTag({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null
  return (
    <span data-background-count={count} title={t.background.listTitle(count)} className={cn('relative inline-flex min-h-6 shrink-0 items-center px-[10px] text-[12px] font-semibold whitespace-nowrap text-ink', className)}>
      <span aria-hidden="true" className="absolute inset-0 rounded-full border border-hairline-strong bg-tint-yellow" />
      <span className="relative inline-flex items-center gap-1.5">
        <LoaderCircleIcon aria-hidden="true" className="riso-spin size-3 motion-reduce:animate-none" strokeWidth={2.8} />
        {t.background.mark(count)}
      </span>
    </span>
  )
}
