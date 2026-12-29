import type { ReactNode } from 'react'
import { MoonIcon, SquareTerminalIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { RowState, RowTone } from './row-state'

// A row's name. At rest it steps back, so that the headings and the rows where something happens stand out without a color; what is new
// for the person is bold.
export function RowName({ tone, current, children }: { tone: RowTone; current: boolean; children: ReactNode }) {
  const quiet = tone === 'rest' || tone === 'sleep' || tone === 'background'
  return (
    <span
      data-row-name
      className={cn('flex min-w-0 items-center gap-1.5 text-[13px] leading-5', tone === 'fresh' ? 'font-semibold' : 'font-normal', quiet && !current ? 'text-sidebar-muted' : 'text-sidebar-fg')}
    >
      {children}
    </span>
  )
}

export function Spinner({ className }: { className?: string }) {
  return <span aria-hidden="true" data-status-spinner className={cn('block size-3 shrink-0 rounded-full border-[1.5px] border-busy-text/25 border-t-busy-text motion-safe:animate-spin', className)} />
}

// What rows that are not shown have to say: one of them waits for the person, or is stuck.
export type Alarm = 'wait' | 'failed'
export const AlarmDot = ({ tone, className }: { tone: Alarm; className?: string }) => (
  <span aria-hidden="true" data-dot={tone} className={cn('size-2 shrink-0 rounded-full', tone === 'wait' ? 'bg-attention-dot' : 'bg-red-text', className)} />
)

const dot: Partial<Record<RowTone, string>> = { wait: 'bg-attention-dot', failed: 'bg-red-text', fresh: 'bg-sidebar-fg' }

// The one thing at the right of a row: amber waits for the person, a blue spinner works, red went wrong, a plain dot is new; what goes on
// without the person (background work, sleep) is gray. rest: what stands there while there is nothing to say. Its words are in the tooltip
// and the name of the whole row.
export function RowStatus({ state, count = 0, rest = null }: { state: RowState; count?: number; rest?: ReactNode }) {
  const { tone } = state
  return (
    <span data-status={tone} className="flex h-5 min-w-4 items-center justify-center gap-1 text-[12px] leading-4 whitespace-nowrap text-sidebar-group tabular-nums">
      {tone === 'busy' ? (
        <Spinner />
      ) : tone === 'background' ? (
        <>
          <SquareTerminalIcon aria-hidden="true" className="size-3 shrink-0" strokeWidth={2} />
          {count}
        </>
      ) : tone === 'sleep' ? (
        <MoonIcon aria-hidden="true" className="size-3 shrink-0" strokeWidth={2} />
      ) : dot[tone] ? (
        <span aria-hidden="true" data-dot className={cn('size-2 shrink-0 rounded-full', dot[tone])} />
      ) : (
        rest
      )}
    </span>
  )
}
