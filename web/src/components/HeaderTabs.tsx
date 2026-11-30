import { NavLink } from 'react-router'
import { cn } from '@/lib/utils'

export interface HeaderTabItem {
  key: string
  label: string
  to: string
  end?: boolean
}

const headerTabClass = ({ isActive }: { isActive: boolean }) =>
  cn(
    'inline-flex h-7 shrink-0 items-center rounded-ticket px-2.5 text-[13.5px] leading-none whitespace-nowrap no-underline transition-colors outline-none focus-visible:shadow-focus',
    isActive
      ? 'bg-surface-elevated font-semibold text-ink shadow-surface'
      : 'font-medium text-ink-500 hover:text-ink',
  )

// Compact segmented route-tab switcher used in top 48px header bars (Agent pages and Project pages).
export function HeaderTabs({
  'aria-label': ariaLabel,
  items,
  className,
  'data-agent-tabs': dataAgentTabs,
  'data-project-tabs': dataProjectTabs,
}: {
  'aria-label': string
  items: readonly HeaderTabItem[]
  className?: string
  'data-agent-tabs'?: ''
  'data-project-tabs'?: ''
}) {
  return (
    <nav
      aria-label={ariaLabel}
      data-agent-tabs={dataAgentTabs}
      data-project-tabs={dataProjectTabs}
      className={cn(
        'window-no-drag inline-flex h-8 shrink-0 items-center gap-0.5 rounded-input border border-hairline bg-surface-subtle p-0.5 max-nav:overflow-x-auto max-nav:no-scrollbar',
        className,
      )}
    >
      {items.map((item) => (
        <NavLink key={item.key} to={item.to} end={item.end} className={headerTabClass}>
          {item.label}
        </NavLink>
      ))}
    </nav>
  )
}
