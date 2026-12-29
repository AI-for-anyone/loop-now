import { useContext, useId, useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import { ArrowLeftIcon, ChevronDownIcon } from 'lucide-react'
import { BrandWordmark } from '@/components/BrandWordmark'
import { NavIcon } from '@/components/NavIcon'
import { hasInsetTitleBar } from '@/features/desktop/desktop'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { barButtonClass, enterBar, PhoneShellContext, subscribeBar, topBarEntry, useWaitingElsewhere } from './phone-shell'

const text = t.shell.phone

// The phone shell's single top bar. Pages put their own content into it with <PhoneBar>; the one with the highest priority
// wins (an Agent's chat over the Agent page, which is over a plain page header), and the latest of equals. With none, the
// bar shows the menu button and the wordmark.

// The bar element itself, placed by the shell at the top of the screen. In a window of the desktop app this narrow, the window's own
// buttons stand at its left (macOS), and it moves the window.
export function PhoneBarFrame({ slotRef, windowButtons }: { slotRef: (element: HTMLElement | null) => void; windowButtons: boolean }) {
  const top = useSyncExternalStore(subscribeBar, topBarEntry, () => null)
  return (
    <header
      data-phone-bar
      className={cn(
        'relative z-30 flex h-[52px] shrink-0 items-center border-b border-hairline bg-surface-canvas px-1 text-ink tiny:hidden',
        windowButtons && 'pl-[78px]',
        hasInsetTitleBar() && 'window-drag',
      )}
    >
      <div ref={slotRef} className="flex h-full min-w-0 flex-1 items-center gap-0.5" />
      {top === null && (
        <div className={cn('absolute inset-0 flex items-center gap-0.5 px-1', windowButtons && 'pl-[78px]')}>
          <PhoneMenuButton />
          <Link to="/" className="ml-1 rounded-sm outline-none focus-visible:shadow-focus">
            <BrandWordmark />
          </Link>
        </div>
      )}
    </header>
  )
}

// ☰: opens the drawer; a dot when something waits for the person elsewhere.
export function PhoneMenuButton() {
  const shell = useContext(PhoneShellContext)
  const waiting = useWaitingElsewhere()
  return (
    <button
      type="button"
      data-phone-menu
      aria-label={waiting ? `${t.shell.menu} · ${text.waitingElsewhere}` : t.shell.menu}
      onClick={() => shell?.openDrawer()}
      className={barButtonClass}
    >
      <NavIcon name="menu" className="size-[22px] [stroke-width:2.4]" />
      {waiting && (
        <span
          aria-hidden="true"
          data-waiting-dot
          className="absolute top-[9px] right-[9px] size-[9px] rounded-full bg-attention ring-2 ring-surface-canvas"
        />
      )}
    </button>
  )
}

// ←: back to where the page belongs (the task list, the settings list, the Agent's conversation).
export function PhoneBackButton({ to, label }: { to: string; label: string }) {
  return (
    <Link to={to} aria-label={label} title={label} className={barButtonClass}>
      <ArrowLeftIcon aria-hidden="true" className="size-[22px]" strokeWidth={2.2} />
    </Link>
  )
}

export interface PhoneBarProps {
  // Higher wins when several pages put content in the bar at once.
  priority?: number
  // A way back instead of the menu button.
  back?: { to: string; label: string }
  title: ReactNode
  // Accessible name of the title when it is not plain text.
  titleLabel?: string
  subtitle?: ReactNode
  // The title opens a menu (the current Agent's): it becomes a button with a chevron.
  onTitle?: () => void
  titleOpen?: boolean
  titleControls?: string
  right?: ReactNode
}

// Content for the top bar. Renders nothing outside the phone shell.
export function PhoneBar({ priority = 0, ...props }: PhoneBarProps) {
  const shell = useContext(PhoneShellContext)
  const id = useId()
  const top = useSyncExternalStore(subscribeBar, topBarEntry, () => null)
  useLayoutEffect(() => {
    if (!shell) return
    return enterBar(id, priority)
  }, [id, priority, shell])
  if (!shell?.slot || top !== id) return null
  return createPortal(<PhoneBarRow {...props} />, shell.slot)
}

function PhoneBarRow({ back, title, titleLabel, subtitle, onTitle, titleOpen, titleControls, right }: Omit<PhoneBarProps, 'priority'>) {
  const heading = (
    <span className="flex min-w-0 flex-col">
      <span className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 truncate text-[16.5px] leading-[22px] font-semibold tracking-[-0.01em]">{title}</span>
        {onTitle && (
          <ChevronDownIcon
            aria-hidden="true"
            className={cn('size-4 shrink-0 text-ink-500 transition-transform', titleOpen && 'rotate-180')}
            strokeWidth={2.6}
          />
        )}
      </span>
      {subtitle && <span className="flex min-w-0 items-center gap-1.5 text-[12px] leading-4 font-medium text-ink-500">{subtitle}</span>}
    </span>
  )
  return (
    <>
      {back ? <PhoneBackButton to={back.to} label={back.label} /> : <PhoneMenuButton />}
      <h1 className="flex min-w-0 flex-1">
        {onTitle ? (
          <button
            type="button"
            data-phone-title
            aria-label={titleLabel}
            aria-expanded={titleOpen}
            aria-controls={titleControls}
            aria-haspopup="dialog"
            onClick={onTitle}
            className={cn(
              'flex min-w-0 cursor-pointer items-center rounded-ticket px-2 py-1 text-left outline-none focus-visible:shadow-focus',
              titleOpen && 'bg-surface-active',
            )}
          >
            {heading}
          </button>
        ) : (
          <span data-phone-title aria-label={titleLabel} className="flex min-w-0 items-center px-2 py-1">
            {heading}
          </span>
        )}
      </h1>
      {right ?? <span aria-hidden="true" className="size-11 shrink-0" />}
    </>
  )
}
