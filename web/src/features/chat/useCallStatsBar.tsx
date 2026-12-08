import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { contextLevel, percent, type CallFigures } from './call-stats'
import { levelText, lineSegments, ringText } from './call-stats-view'
import { CallStatsCard, ContextRing } from './CallStats'

// Opens the card on hover (after a short wait) and keeps it while the pointer is on it; a click pins it open or closes it.
function useHoverOpen() {
  const [open, setOpen] = useState(false)
  const pinned = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const later = (fn: () => void, wait: number) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(fn, wait)
  }
  return {
    open,
    setOpen: (next: boolean) => {
      clearTimeout(timer.current)
      if (!next) pinned.current = false
      setOpen(next)
    },
    toggle: () => {
      clearTimeout(timer.current)
      pinned.current = !(open && pinned.current)
      setOpen(pinned.current)
    },
    enter: () => {
      if (!open) later(() => setOpen(true), 180)
      else clearTimeout(timer.current)
    },
    leave: () => {
      if (pinned.current) return clearTimeout(timer.current)
      later(() => setOpen(false), 220)
    },
  }
}

// Desktop: the ring for the composer's toolbar and the line under it, both opening the card above the composer. live: the
// reply is going on (the dot pulses).
export function useCallStatsBar(figures: CallFigures, live: boolean): { ring: ReactNode; line: ReactNode } {
  const hover = useHoverOpen()
  const anchor = useRef<HTMLDivElement>(null)
  const c = t.callStats
  const segments = lineSegments(figures)
  const level = contextLevel(figures.share)
  const ring = (
    // Its own provider: the composer is also shown outside the app's (in tests, on the phone shell).
    <TooltipProvider delayDuration={250}>
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-context-meter
          aria-label={ringText(figures)}
          aria-expanded={hover.open}
          onClick={hover.toggle}
          className={cn(
            'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-1.5 font-mono text-[11.5px] font-semibold tabular-nums outline-none hover:bg-surface-hover focus-visible:shadow-focus',
            figures.share === null ? 'text-ink-500' : levelText[level],
          )}
        >
          <ContextRing figures={figures} />
          {figures.share !== null && <span>{percent(figures.share)}</span>}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{level === 'danger' ? `${ringText(figures)} · ${c.ringDanger}` : level === 'warning' ? `${ringText(figures)} · ${c.ringWarning}` : ringText(figures)}</TooltipContent>
    </Tooltip>
    </TooltipProvider>
  )
  const line = (
    <div ref={anchor} className="flex min-w-0 justify-center border-t border-dashed border-hairline-strong px-3 pt-1 pb-1.5">
      <button
        type="button"
        data-call-stats-line
        aria-label={c.lineLabel}
        aria-expanded={hover.open}
        onClick={hover.toggle}
        onPointerEnter={hover.enter}
        onPointerLeave={hover.leave}
        className="flex min-w-0 cursor-pointer items-center gap-1.5 truncate rounded-md px-1.5 font-mono text-[11.5px] leading-5 text-ink-700 tabular-nums outline-none hover:bg-surface-hover focus-visible:shadow-focus"
      >
        <span
          aria-hidden="true"
          title={live ? c.live : undefined}
          className={cn('size-1.5 shrink-0 rounded-full', live ? 'animate-pulse bg-riso-blue motion-reduce:animate-none' : figures.call ? 'bg-riso-blue/70' : 'bg-ink-500/40')}
        />
        {segments.map((segment, i) => (
          <span key={i} className="inline-flex items-center gap-1.5 whitespace-nowrap">
            {i > 0 && <span aria-hidden="true" className="text-ink-500/60">·</span>}
            {segment}
          </span>
        ))}
      </button>
    </div>
  )
  return {
    ring,
    line: (
      <PopoverPrimitive.Root open={hover.open} onOpenChange={hover.setOpen}>
        <PopoverPrimitive.Anchor asChild>{line}</PopoverPrimitive.Anchor>
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            side="top"
            align="center"
            sideOffset={6}
            collisionPadding={12}
            aria-label={c.title}
            onPointerEnter={hover.enter}
            onPointerLeave={hover.leave}
            onOpenAutoFocus={(event) => event.preventDefault()}
            className="z-50 w-[min(420px,calc(100vw-24px))] rounded-card border border-hairline-strong bg-surface-elevated shadow-floating outline-none"
          >
            <CallStatsCard figures={figures} />
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    ),
  }
}

