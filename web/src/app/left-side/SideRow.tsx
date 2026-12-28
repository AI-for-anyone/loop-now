import type { ReactNode } from 'react'
import { MoonIcon, SquareTerminalIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { RowState, RowTone } from './row-state'
import { statusTime } from './side-row'

// The two lines of a row. A row where nothing happens is quiet: its name steps back too.
export function RowText({ title, line, tone, current }: { title: ReactNode; line: string; tone: RowTone; current: boolean }) {
  const quiet = tone === 'rest' || tone === 'sleep'
  return (
    <span className="block min-w-0">
      <span className={cn('flex min-w-0 items-center gap-1.5 text-[13px] leading-5', quiet && !current ? 'font-normal text-sidebar-muted' : 'font-medium text-sidebar-fg')}>{title}</span>
      <span
        data-row-line
        title={line}
        className={cn('block truncate text-[12px] leading-4', tone === 'failed' ? 'text-red-text' : quiet ? 'text-sidebar-group' : 'text-sidebar-muted')}
      >
        {line}
      </span>
    </span>
  )
}

// The column at the right: the status on the name's line, a small mark on the second.
export function RowEnd({ children }: { children: ReactNode }) {
  return <span className="grid h-9 grid-rows-[20px_16px] content-center items-center justify-items-end text-sidebar-group">{children}</span>
}

const toneClass: Partial<Record<RowTone, string>> = {
  wait: 'text-attention-text',
  busy: 'text-busy-text',
  failed: 'text-red-text',
  fresh: 'text-fresh-text',
}

export function Spinner({ className }: { className?: string }) {
  return <span aria-hidden="true" data-status-spinner className={cn('block size-3 shrink-0 rounded-full border-2 border-busy-text/25 border-t-busy-text motion-safe:animate-spin', className)} />
}

// One status: a spinner while it works, else a dot in the color of what it means and the time. quiet: only the time, where the row
// already shows the color. label: the status in words.
export function RowStatus({ state, now, label, count = 0, quiet = false }: { state: RowState; now: number; label: string; count?: number; quiet?: boolean }) {
  const time = statusTime(state, now)
  const { tone } = state
  return (
    <span
      data-status={tone}
      title={label || undefined}
      className={cn('flex items-center gap-1 text-[12px] leading-4 whitespace-nowrap tabular-nums', !quiet && toneClass[tone])}
    >
      {tone === 'background' ? (
        <>
          <SquareTerminalIcon aria-hidden="true" className="size-3 shrink-0" strokeWidth={2} />
          {count}
        </>
      ) : tone === 'sleep' ? (
        <MoonIcon aria-hidden="true" className="size-3 shrink-0" strokeWidth={2} />
      ) : tone === 'busy' && time === null ? (
        <Spinner />
      ) : (
        <>
          {!quiet && (tone === 'wait' || tone === 'fresh' || tone === 'failed') && <span aria-hidden="true" data-dot className="size-2 shrink-0 rounded-full bg-current" />}
          {time}
        </>
      )}
    </span>
  )
}
