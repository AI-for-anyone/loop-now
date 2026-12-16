import { HandIcon, MoonIcon, MoreHorizontal, SquareTerminalIcon } from 'lucide-react'
import { useState, type DragEvent, type PointerEvent, type ReactNode, type Ref } from 'react'
import { Link } from 'react-router'
import { DropdownMenu } from 'radix-ui'
import { AgentAvatar } from '@/components/AgentAvatar'
import { ManagerFlag } from '@/components/ManagerBadge'
import { RuntimeMark } from '@/components/RuntimeBadge'
import type { Schemas } from '@/api/client'
import type { PendingCounts } from '@/api/console-inbox'
import { PendingBadge } from '@/features/console-inbox/PendingBadge'
import { t } from '@/i18n'
import { navMenuContentClass, navRowClass } from '@/lib/nav-row'
import { agentPath, type Scope } from '@/lib/scope'
import { cn } from '@/lib/utils'

const text = t.shell

// At most one compact status symbol on the right of each Agent row, by priority: replying (spinner), background tasks still running
// (small pill with shell glyph and count), sleep (moon glyph), Manager (flag glyph). Full words go in the tooltip and screen-reader
// text. Nothing is shown when idle.
export function StatusTag({ agent, current }: { agent: Schemas['AgentListItem']; current: boolean }) {
  if (agent.busy) {
    return (
      <span data-status="busy" title={text.chips.busy} className="inline-flex size-[18px] shrink-0 items-center justify-center">
        <span
          aria-hidden="true"
          data-status-spinner
          className={cn(
            'size-3 rounded-full border-2 border-status-busy/25 border-t-status-busy motion-safe:animate-spin',
            current && 'border-sidebar-active-fg/25 border-t-sidebar-active-fg',
          )}
        />
        <span className="sr-only">{text.chips.busy}</span>
      </span>
    )
  }
  if (agent.backgroundTaskCount > 0) {
    const label = t.background.listTitle(agent.backgroundTaskCount)
    return (
      <span
        data-status="background"
        title={label}
        className={cn(
          'inline-flex h-[18px] shrink-0 items-center gap-0.5 rounded-full px-1.5 text-[11px] leading-none font-semibold tabular-nums whitespace-nowrap',
          current ? 'bg-sidebar-active-fg text-sidebar-active-bg' : 'bg-sidebar-active-bg text-sidebar-active-fg',
        )}
      >
        <SquareTerminalIcon aria-hidden="true" className="size-3 shrink-0" strokeWidth={2.4} />
        <span aria-hidden="true">{agent.backgroundTaskCount}</span>
        <span className="sr-only">{label}</span>
      </span>
    )
  }
  const quiet = current ? 'bg-sidebar-active-fg text-sidebar-active-bg' : 'bg-sidebar-control-bg text-sidebar-control-fg'
  const sleeping = agent.sleep?.state === 'sleeping' && agent.sleep.wakeAt ? agent.sleep : null
  if (sleeping) {
    const label = [t.sleep.until(sleeping.wakeAt!), sleeping.reason].filter(Boolean).join(' · ')
    return (
      <span
        data-status="sleeping"
        title={label}
        className={cn('inline-flex size-[18px] shrink-0 items-center justify-center rounded-full', quiet)}
      >
        <MoonIcon aria-hidden="true" className="size-3 shrink-0" strokeWidth={2.4} />
        <span className="sr-only">{label}</span>
      </span>
    )
  }
  if (agent.isManager) {
    return (
      <span
        data-status="manager"
        title={t.agents.managerTitle}
        className={cn('inline-flex size-[18px] shrink-0 items-center justify-center rounded-full', quiet)}
      >
        <ManagerFlag className="size-3 shrink-0" />
        <span className="sr-only">{t.agents.managerTitle}</span>
      </span>
    )
  }
  return null
}

// When the server can't be reached and nothing has loaded yet, show a skeleton placeholder with the unreachable message.
export function SidebarSkeleton() {
  return (
    <div className="grid gap-1.5 px-1 pt-1">
      <span aria-hidden="true" className="riso-skeleton h-8 rounded-ticket opacity-35" />
      <span aria-hidden="true" className="riso-skeleton h-8 rounded-ticket opacity-25" />
      <span aria-hidden="true" className="riso-skeleton h-8 rounded-ticket opacity-15" />
      <p role="status" className="px-1.5 text-[12.5px] font-semibold text-sidebar-fg">
        {t.errors.unreachable}
      </p>
    </div>
  )
}

// Single Agent navigation row used both inside project tree nodes and in the Platform Agents group. The li is a row of a reorderable list
// (data-reorder-item, see app/sidebar-drag.ts).
export function AgentRow({
  agent,
  scope,
  current,
  pending,
  approval = false,
  tall = false,
  onSelect,
  rowRef,
  dragging = false,
  handle,
  menu,
}: {
  agent: Schemas['AgentListItem']
  scope: Scope
  current: boolean
  pending: PendingCounts | undefined
  // An approval of this Agent waits for the person: a stamp instead of the count (the phone drawer).
  approval?: boolean
  // The phone drawer's 44px row.
  tall?: boolean
  onSelect?: () => void
  rowRef?: Ref<HTMLAnchorElement>
  // The row is being dragged to a new place.
  dragging?: boolean
  // What the row's link does when the row can be dragged (dragHandleProps).
  handle?: { onPointerDown?: (event: PointerEvent<HTMLElement>) => void; onDragStart?: (event: DragEvent) => void }
  // The items of the row's ⋯ menu; without them the row has no ⋯ button.
  menu?: ReactNode
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <li data-reorder-item className={cn('group/agent relative min-w-0', menu && tall && 'flex items-center gap-0.5', dragging && 'opacity-40')}>
      <Link
        ref={rowRef}
        to={agentPath(scope, agent.id)}
        onClick={onSelect}
        aria-current={current ? 'page' : undefined}
        {...handle}
        className={cn(
          navRowClass(current, 'agent'),
          tall && 'h-11 rounded-ticket text-[15px]',
          menu && tall && 'min-w-0 flex-1',
          // The ⋯ button sits over the row's right end on a computer: the row keeps its hover look while the pointer is on the button.
          menu && !tall && !current && (menuOpen ? 'bg-sidebar-hover text-sidebar-fg' : 'group-hover/agent:bg-sidebar-hover group-hover/agent:text-sidebar-fg'),
        )}
      >
        <AgentAvatar size="sm" id={agent.id} busy={agent.busy} sleeping={!agent.busy && agent.sleep?.state === 'sleeping'} />
        <span title={agent.name} className="min-w-0 flex-1 truncate">
          {agent.name}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 empty:hidden">
          <StatusTag agent={agent} current={current} />
          {approval ? (
            <span
              title={t.shell.phone.approveLabel(agent.name)}
              data-approval-stamp
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-attention px-1.5 text-[11.5px] leading-[18px] font-bold text-attention-fg [box-shadow:inset_0_0_0_1.25px_var(--attention-ring)]"
            >
              <span className="sr-only">{t.shell.phone.approveLabel(agent.name)}</span>
              <HandIcon aria-hidden="true" className="size-3" strokeWidth={2.6} />
              <span aria-hidden="true">{t.shell.phone.approveStamp}</span>
            </span>
          ) : (
            <PendingBadge sticker counts={pending} />
          )}
          {/* The phone drawer leaves the runtime mark out: the name and what waits matter more in its width. */}
          {!tall && <RuntimeMark runtime={agent.runtime} />}
        </span>
      </Link>
      {menu && (
        <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              aria-label={text.tree.agentActions(agent.name)}
              title={text.tree.agentActions(agent.name)}
              className={cn(
                'inline-flex cursor-pointer items-center justify-center rounded-sm text-sidebar-muted transition-colors outline-none hover:bg-sidebar-control-bg/80 hover:text-sidebar-fg focus-visible:shadow-focus',
                tall
                  ? 'size-9 shrink-0'
                  : cn(
                      'absolute top-1/2 right-1.5 size-6 -translate-y-1/2',
                      current ? 'bg-sidebar-active-bg text-sidebar-active-fg' : 'bg-sidebar-hover',
                      menuOpen ? 'opacity-100' : 'opacity-0 group-hover/agent:opacity-100 group-focus-within/agent:opacity-100',
                    ),
              )}
            >
              <MoreHorizontal aria-hidden="true" className="size-3.5" strokeWidth={2.2} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content side="bottom" align="end" sideOffset={4} collisionPadding={8} className={navMenuContentClass}>
              {menu}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </li>
  )
}
