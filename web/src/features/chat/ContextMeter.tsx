import { useEffect, useRef, useState } from 'react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { BottomSheet } from '@/features/phone/BottomSheet'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { contextLevel, type CallFigures } from './call-stats'
import { ringText } from './call-stats-view'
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

// The context ring of the message box's row, just left of Send: how full the context is, as a slim ring with nothing inside.
// Its name (and, on a desktop, its tooltip) says the share and, past 80%, that the context is filling up. size: the button's
// width in px, around a 16 px ring (20 px on a phone) so it stays easy to hit. phone: a tap opens the card as a bottom sheet;
// otherwise the card opens above the ring on hover (after a short wait), or on a click or Enter, which keeps it open until a
// second click, Esc or a click elsewhere.
export function ContextMeter({ figures, size = 28, phone = false }: { figures: CallFigures; size?: number; phone?: boolean }) {
  const c = t.callStats
  const level = contextLevel(figures.share)
  const label = level === 'danger' ? `${ringText(figures)} · ${c.ringDanger}` : level === 'warning' ? `${ringText(figures)} · ${c.ringWarning}` : ringText(figures)
  return phone ? <SheetMeter figures={figures} size={size} label={label} /> : <HoverMeter figures={figures} size={size} label={label} />
}

const meterClass = 'relative inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:shadow-focus'

function HoverMeter({ figures, size, label }: { figures: CallFigures; size: number; label: string }) {
  const hover = useHoverOpen()
  const trigger = useRef<HTMLButtonElement>(null)
  // Whether the focus is on something in the card (its Show calls button); the card never takes the focus itself.
  const focusInCard = useRef(false)
  return (
    <PopoverPrimitive.Root open={hover.open} onOpenChange={hover.setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button
          ref={trigger}
          type="button"
          data-context-meter
          aria-label={label}
          title={label}
          onClick={(event) => {
            // The ring pins the card itself (Radix would only toggle it).
            event.preventDefault()
            hover.toggle()
          }}
          onPointerEnter={hover.enter}
          onPointerLeave={hover.leave}
          className={cn(meterClass, 'hover:bg-surface-hover data-[state=open]:bg-surface-hover')}
          style={{ width: size, height: size }}
        >
          <ContextRing figures={figures} />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          aria-label={t.callStats.title}
          onPointerEnter={hover.enter}
          onPointerLeave={hover.leave}
          onOpenAutoFocus={(event) => event.preventDefault()}
          // Closing leaves the focus where it is (a hover over the ring must not take it from the message box); only when it
          // was in the card does it go back to the ring.
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (focusInCard.current) trigger.current?.focus()
            focusInCard.current = false
          }}
          onFocusCapture={() => {
            focusInCard.current = true
          }}
          onBlurCapture={() => {
            focusInCard.current = false
          }}
          className="z-50 w-[min(420px,calc(100vw-24px))] rounded-card border border-hairline-strong bg-surface-elevated shadow-floating outline-none"
        >
          <CallStatsCard figures={figures} />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

function SheetMeter({ figures, size, label }: { figures: CallFigures; size: number; label: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        data-context-meter
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className={cn(meterClass, 'active:bg-surface-hover')}
        style={{ width: size, height: size }}
      >
        <ContextRing figures={figures} size={20} />
      </button>
      <BottomSheet open={open} onOpenChange={setOpen} title={t.callStats.sheetTitle}>
        <CallStatsCard figures={figures} className="px-4 pt-1 pb-[max(16px,env(safe-area-inset-bottom))]" />
      </BottomSheet>
    </>
  )
}
