import { CircleUserRoundIcon, HandIcon, MoonIcon, MoreHorizontal, SquareTerminalIcon } from 'lucide-react'
import { useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from 'react'
import { Link, useNavigate } from 'react-router'
import { DropdownMenu } from 'radix-ui'
import { AgentAvatar } from '@/components/AgentAvatar'
import { ManagerFlag } from '@/components/ManagerBadge'
import { BareRuntimeMark } from '@/components/runner-picker/RuntimeMark'
import type { Schemas } from '@/api/client'
import type { PendingCounts } from '@/api/console-inbox'
import { RowName, RowStatus } from '@/app/left-side/SideRow'
import { sideRowClass, statusLabel, treeItemClass } from '@/app/left-side/side-row'
import { taskLines, type RowState } from '@/app/left-side/row-state'
import { useChangeAvatar } from '@/features/avatar/context'
import { PendingBadge } from '@/features/console-inbox/PendingBadge'
import type { PanelPageKind } from '@/features/file-panel/panel-context'
import { panelPageIcon, panelPageName, useOfferedPages } from '@/features/file-panel/panel-pages'
import { t } from '@/i18n'
import { agentMood } from '@/lib/agent-mood'
import { navMenuContentClass, navMenuItemClass, navRowClass } from '@/lib/nav-row'
import { useRuntimeLookup } from '@/lib/runtime'
import { agentPath, type Scope } from '@/lib/scope'
import { cn } from '@/lib/utils'

const text = t.shell

// The phone drawer's compact status symbol at the right of an Agent, at most one, by priority: replying (spinner), background tasks still running
// (small pill with shell glyph and count), sleep (moon glyph), Manager (flag glyph). Full words go in the tooltip and screen-reader
// text. Nothing is shown when idle.
function StatusTag({ agent, current }: { agent: Schemas['AgentListItem']; current: boolean }) {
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

type RowHandle = {
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void
  onDragStart?: (event: DragEvent) => void
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void
  'aria-keyshortcuts'?: string
}

// The Agent's own pages in its row's menu.
function PageItems({ onChoose }: { onChoose: (page: PanelPageKind) => void }) {
  return useOfferedPages().map((page) => {
    const Icon = panelPageIcon[page]
    return (
      <DropdownMenu.Item key={page} onSelect={() => onChoose(page)} className={navMenuItemClass}>
        <Icon aria-hidden="true" className="size-4 text-ink-500" strokeWidth={1.9} />
        <span>{panelPageName(page)}</span>
      </DropdownMenu.Item>
    )
  })
}

// The ⋯ button of a row and its menu: the Agent's own pages, which open beside its conversation, its avatar, then what else the row offers.
function RowMenu({
  agent,
  scope,
  open,
  onOpenChange,
  onSelect,
  className,
  children,
}: {
  agent: Schemas['AgentListItem']
  scope: Scope
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect?: () => void
  className: string
  children: ReactNode
}) {
  const { name } = agent
  const navigate = useNavigate()
  const trigger = useRef<HTMLButtonElement>(null)
  // The page opens once the menu is closed and the button has the focus back: closing the page then gives it back to the button too.
  // So does the avatar's dialog.
  const chosen = useRef<PanelPageKind | 'avatar' | null>(null)
  const changeAvatar = useChangeAvatar()
  const onClosed = (event: Event) => {
    const page = chosen.current
    if (!page) return
    chosen.current = null
    event.preventDefault()
    trigger.current?.focus({ preventScroll: true })
    if (page === 'avatar') return changeAvatar?.({ id: agent.id, name })
    onSelect?.()
    void navigate(agentPath(scope, agent.id, page))
  }
  return (
    <DropdownMenu.Root open={open} onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        <button
          ref={trigger}
          type="button"
          aria-label={text.tree.agentActions(name)}
          title={text.tree.agentActions(name)}
          className={cn(
            'inline-flex cursor-pointer items-center justify-center text-sidebar-muted transition-colors outline-none hover:text-sidebar-fg focus-visible:shadow-focus',
            className,
          )}
        >
          <MoreHorizontal aria-hidden="true" className="size-3.5" strokeWidth={2.2} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content side="bottom" align="end" sideOffset={4} collisionPadding={8} onCloseAutoFocus={onClosed} className={navMenuContentClass}>
          <PageItems onChoose={(page) => (chosen.current = page)} />
          {changeAvatar && (
            <>
              <DropdownMenu.Separator className="my-1 h-px bg-hairline" />
              <DropdownMenu.Item onSelect={() => (chosen.current = 'avatar')} className={navMenuItemClass}>
                <CircleUserRoundIcon aria-hidden="true" className="size-4 text-ink-500" strokeWidth={1.9} />
                <span>{t.avatar.change}</span>
              </DropdownMenu.Item>
            </>
          )}
          {children && (
            <>
              <DropdownMenu.Separator className="my-1 h-px bg-hairline" />
              {children}
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

// An Agent on the left side of a computer: its face, its name, and at the right one status, or its CLI's mark while there is nothing to
// say. All of it is about the Agent's own conversation. The status in words, what it does now or did last, and the tasks it works in are in
// the tooltip and in the row's name for screen readers. The face has its color only while the Agent works on a reply, together with the
// spinner at the right; which Agent is shown is told by the row's ground alone. The ⋯ button takes the place of the status while the pointer
// is on the row, or the focus by keyboard; on a touch screen it is always there, beside the status. The li is a row of a reorderable list (data-reorder-item, see app/sidebar-drag.ts).
export function AgentRow({
  agent,
  scope,
  state,
  now,
  current,
  last,
  rowRef,
  onSelect,
  dragging = false,
  handle,
  menu,
}: {
  agent: Schemas['AgentListItem']
  scope: Scope
  state: RowState
  now: number
  current: boolean
  // The last of its list: the line of the tree ends here.
  last: boolean
  rowRef?: Ref<HTMLAnchorElement>
  onSelect?: () => void
  // The row is being dragged to a new place.
  dragging?: boolean
  // What the row's link does to move the row: dragging (dragHandleProps) and keys (moveKeyProps).
  handle?: RowHandle
  // What the row's ⋯ menu has below the Agent's own pages, if anything.
  menu?: ReactNode
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const runtime = useRuntimeLookup().get(agent.runtime)
  const status = statusLabel(state, now, agent.backgroundTaskCount)
  const words = [agent.name, agent.isManager && t.agents.manager, status, state.line, ...taskLines(agent), runtime?.name].filter(Boolean)
  return (
    <li data-reorder-item className={cn('group/agent', treeItemClass(last), dragging && 'opacity-40')}>
      <Link
        ref={rowRef}
        to={agentPath(scope, agent.id)}
        // The Agent that is shown leads to where the person is: no step to go back.
        replace={current}
        onClick={onSelect}
        aria-current={current ? 'page' : undefined}
        aria-label={words.join(' · ')}
        title={words.join('\n')}
        data-tone={state.tone}
        {...handle}
        className={cn(sideRowClass(current), 'pointer-coarse:pr-8', !current && (menuOpen ? 'bg-sidebar-hover' : 'group-hover/agent:bg-sidebar-hover'))}
      >
        <AgentAvatar size="xs" id={agent.id} mood={agentMood(agent)} className={cn(state.tone !== 'busy' && 'grayscale', !current && state.tone === 'rest' && 'opacity-75')} />
        <RowName tone={state.tone} current={current}>
          <span className="min-w-0 truncate">{agent.name}</span>
          {agent.isManager && (
            <span data-manager className="inline-flex shrink-0 text-sidebar-group">
              <ManagerFlag className="size-3" />
            </span>
          )}
        </RowName>
        <span className={cn('transition-opacity not-pointer-coarse:group-hover/agent:opacity-0 not-pointer-coarse:group-has-[:focus-visible]/agent:opacity-0', menuOpen && 'not-pointer-coarse:opacity-0')}>
          <RowStatus
            state={state}
            count={agent.backgroundTaskCount}
            rest={
              runtime && (
                <span data-runtime className="opacity-60">
                  <BareRuntimeMark runtime={runtime} className="size-3" />
                </span>
              )
            }
          />
        </span>
      </Link>
      <RowMenu
        agent={agent}
        scope={scope}
        open={menuOpen}
        onOpenChange={setMenuOpen}
        onSelect={onSelect}
        className={cn('absolute top-1 right-1 size-6 rounded-[4px]', menuOpen ? 'opacity-100' : 'opacity-0 pointer-coarse:opacity-100 group-hover/agent:opacity-100 group-has-[:focus-visible]/agent:opacity-100')}
      >
        {menu}
      </RowMenu>
    </li>
  )
}

// An Agent in the phone's drawer: one 44 px row with the status symbol, an approval's stamp or what waits, and the ⋯ button beside it.
export function PhoneAgentRow({
  agent,
  scope,
  current,
  pending,
  approval,
  onSelect,
  rowRef,
  menu,
}: {
  agent: Schemas['AgentListItem']
  scope: Scope
  current: boolean
  pending: PendingCounts | undefined
  // An approval of this Agent waits for the person: a stamp instead of the count.
  approval: boolean
  onSelect?: () => void
  rowRef?: Ref<HTMLAnchorElement>
  // What the row's ⋯ menu has below the Agent's own pages.
  menu: ReactNode
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <li className="group/agent relative flex min-w-0 items-center gap-0.5">
      <Link
        ref={rowRef}
        to={agentPath(scope, agent.id)}
        onClick={onSelect}
        aria-current={current ? 'page' : undefined}
        className={cn(navRowClass(current), 'h-11 min-w-0 flex-1 rounded-ticket text-[15px]')}
      >
        <AgentAvatar size="md" id={agent.id} mood={agentMood(agent)} />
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
        </span>
      </Link>
      <RowMenu agent={agent} scope={scope} open={menuOpen} onOpenChange={setMenuOpen} onSelect={onSelect} className="size-9 shrink-0 rounded-sm hover:bg-sidebar-control-bg/80">
        {menu}
      </RowMenu>
    </li>
  )
}
