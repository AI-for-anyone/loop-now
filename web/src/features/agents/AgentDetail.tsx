import { useCallback, useRef, useState, type KeyboardEvent } from 'react'
import { Link, Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router'
import { ArrowLeftIcon, EllipsisIcon } from 'lucide-react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { ErrorAlert } from '@/components/ErrorAlert'
import { ManagerBadge } from '@/components/ManagerBadge'
import { BarlessTop } from '@/components/PageHeader'
import { RuntimeMark } from '@/components/RuntimeBadge'
import { Sheet } from '@/components/Sheet'
import { barLeadClass } from '@/app/side-button'
import { hasInsetTitleBar } from '@/features/desktop/desktop'
import type { Schemas } from '@/api/client'
import { useAgent, useAgentStatus, useProjects } from '@/api/queries'
import { config } from '@/config'
import { runPhaseText } from '@/features/chat/run-status-text'
import { useRuntimeLookup } from '@/lib/runtime'
import { t } from '@/i18n'
import { useScope } from '@/features/projects/scope-context'
import { isNotFound } from '@/lib/errors'
import { agentPath, agentScope, projectBase, sameScope, type Scope } from '@/lib/scope'
import { cn } from '@/lib/utils'
import type { PanelPageKind } from '@/features/file-panel/panel-context'
import { panelPageIcon, panelPageName, useOfferedPages } from '@/features/file-panel/panel-pages'
import { PanelShowButton } from '@/features/file-panel/PanelShowButton'
import type { AgentOutletContext, AgentStickerState } from './agent-context'
import { agentPageOf } from './agent-pages'
import { AgentAddress } from './AgentAddress'
import { SleepUntil } from '@/features/sleep/SleepUntil'
import { RunnerChip } from '@/features/chat/RunnerChip'
import { AgentMenu } from '@/features/phone/AgentMenu'
import { lastChat } from '@/features/phone/last-chat'
import { PhoneBar } from '@/features/phone/PhoneBar'
import { usePhoneShell } from '@/lib/use-media-query'

const toneClass = { wait: 'text-attention-text', busy: 'text-busy-text', success: 'text-green-text' }
const dotClass = { wait: 'bg-attention', busy: 'bg-status-busy', success: 'bg-green' }

// Compact status indicator in the header bar: a colored dot plus Waiting for your approval, Busy (and the current phase) or Idle.
function StatusDot({ state }: { state: AgentStickerState }) {
  const [tone, label] = state.asks ? (['wait', state.asks === 'question' ? t.permissions.question.label : t.permissions.request.label] as const) : state.busy ? (['busy', t.agents.busy] as const) : (['success', t.agents.idle] as const)
  const phase = tone === 'busy' ? state.phase : null
  return (
    <span
      role="status"
      data-agent-status
      data-tone={tone}
      title={[label, phase].filter(Boolean).join(' · ')}
      className={cn(
        'inline-flex min-w-0 shrink items-center gap-1.5 text-[13px] leading-5 font-semibold whitespace-nowrap',
        toneClass[tone],
      )}
    >
      <span aria-hidden="true" className={cn('size-[7px] shrink-0 rounded-full', dotClass[tone])} />
      <span className="min-w-0 truncate">{label}</span>
      {phase && <span className="min-w-0 shrink-[100] truncate font-medium text-ink-700">{phase}</span>}
    </span>
  )
}

const menuItemClass =
  '-mx-2 flex items-center gap-2 rounded-ticket px-2 py-1.5 text-[13px] font-medium text-ink no-underline transition-colors outline-none hover:bg-surface-hover focus-visible:shadow-focus'

// The arrow keys go through the items, as in the menus of the left side.
function onMenuArrow(event: KeyboardEvent<HTMLElement>) {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (step === 0) return
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-menu-item]')]
  const at = items.findIndex((item) => item === document.activeElement)
  event.preventDefault()
  items[at < 0 ? (step > 0 ? 0 : items.length - 1) : (at + step + items.length) % items.length]?.focus()
}

// The menu beside the Agent's name: its own pages, which open beside the conversation (with the left side folded this is the place to reach
// them), its Inbox address (kept visible with its copy button), the runtime and model in words, and the link
// back to the project (or Global for a platform Agent).
function AgentHeaderMenu({ agent, scope, className }: { agent: Schemas['Agent']; scope: Scope; className?: string }) {
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const pages = useOfferedPages()
  const trigger = useRef<HTMLButtonElement>(null)
  // The page opens once the menu is closed and the button has the focus back: closing the page then gives it back to the button too.
  const chosen = useRef<PanelPageKind | null>(null)
  const onClosed = (event: Event) => {
    const page = chosen.current
    if (!page) return
    chosen.current = null
    event.preventDefault()
    trigger.current?.focus({ preventScroll: true })
    void navigate(agentPath(scope, agent.id, page))
  }
  const runtimes = useRuntimeLookup()
  const definition = runtimes.get(agent.runtime)
  const providerRuntime = runtimes.forProvider(agent.model.provider)
  // A local ACP command a person added has only its program's own "default" model and a synthetic provider id, so showing a
  // separate model line would say nothing useful; its name is already on the Runtime line.
  const isAddedCommand = Boolean(definition?.acpCommandId || providerRuntime?.acpCommandId)
  const runtimeText = definition
    ? t.agents.menu.runtimeValue(definition.name, t.runtime.picker.chip.local)
    : runtimes.name(agent.runtime)
  const backTarget = scope.kind === 'project' ? projectBase(scope.project.name) : '/'
  const backLabel = scope.kind === 'project' ? t.agents.menu.backToProject(scope.project.name) : t.agents.menu.backToGlobal

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger
        ref={trigger}
        type="button"
        data-agent-pages=""
        aria-label={t.agents.menu.label}
        title={t.agents.menu.label}
        className={cn(
          'inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-ticket text-ink-500 transition-colors outline-none hover:bg-surface-hover hover:text-ink focus-visible:shadow-focus aria-expanded:bg-surface-active aria-expanded:text-ink',
          className,
        )}
      >
        <EllipsisIcon aria-hidden="true" className="size-4" strokeWidth={2.2} />
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="bottom"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          aria-label={t.agents.menu.title}
          onCloseAutoFocus={onClosed}
          onKeyDown={onMenuArrow}
          className="z-50 flex w-[min(340px,calc(100vw-24px))] flex-col gap-3 rounded-card border border-hairline-strong bg-surface-elevated p-3.5 text-ink shadow-floating outline-none"
        >
          <ul className="-my-1 flex flex-col">
            {pages.map((page) => {
              const Icon = panelPageIcon[page]
              return (
                <li key={page} className="flex flex-col">
                  <button
                    type="button"
                    data-menu-item
                    onClick={() => {
                      chosen.current = page
                      setOpen(false)
                    }}
                    className={cn(menuItemClass, 'cursor-pointer text-left')}
                  >
                    <Icon aria-hidden="true" className="size-4 shrink-0 text-ink-500" strokeWidth={1.9} />
                    <span>{panelPageName(page)}</span>
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="flex min-w-0 flex-col gap-1.5 border-t border-hairline pt-2.5">
            <span className="text-[11.5px] leading-none font-semibold text-ink-500">{t.agents.address.label}</span>
            <AgentAddress address={agent.address} showSrLabel={false} />
          </div>
          <dl className="grid gap-2 border-t border-hairline pt-2.5 text-[12.5px]">
            <div className="flex min-w-0 flex-col gap-0.5">
              <dt className="text-[11.5px] leading-none font-semibold text-ink-500">{t.agents.menu.runtime}</dt>
              <dd className="min-w-0 font-medium [overflow-wrap:anywhere] text-ink">{runtimeText}</dd>
            </div>
            {!isAddedCommand && (
              <div className="flex min-w-0 flex-col gap-0.5">
                <dt className="text-[11.5px] leading-none font-semibold text-ink-500">{t.agents.menu.model}</dt>
                <dd className="min-w-0 font-mono text-[12px] [overflow-wrap:anywhere] text-ink-700">{`${agent.model.provider} · ${agent.model.modelId}`}</dd>
              </div>
            )}
          </dl>
          <div className="border-t border-hairline pt-2">
            <Link
              to={backTarget}
              data-menu-item
              onClick={() => setOpen(false)}
              className={menuItemClass}
            >
              <ArrowLeftIcon aria-hidden="true" className="size-4 shrink-0 text-ink-500" strokeWidth={1.9} />
              <span className="min-w-0 truncate">{backLabel}</span>
            </Link>
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

function AgentDetailView({
  agent,
  scope,
  refreshError,
  live,
  reportLiveStatus,
}: {
  agent: Schemas['Agent']
  scope: Scope
  refreshError: unknown
  live: AgentStickerState | null
  reportLiveStatus: (state: AgentStickerState | null) => void
}) {
  const desktop = hasInsetTitleBar()
  // The live status handed over by the conversation takes precedence; without it, use the periodically polled status endpoint,
  // and until that arrives, the busy/idle state from the Agent details.
  const status = useAgentStatus(agent.id, config.agentListPollMs)
  const polled: AgentStickerState = status.data
    ? {
        busy: status.data.busy,
        phase: status.data.currentRun ? runPhaseText(status.data.currentRun) : null,
        asks: status.data.permissionRequests[0]?.kind ?? null,
        sleep: status.data.sleep,
      }
    : { busy: agent.busy, phase: null, asks: null }
  const statusState = live ?? polled
  const sleeping = !statusState.busy && statusState.sleep?.state === 'sleeping' && statusState.sleep.wakeAt ? statusState.sleep : null
  // Phone shell: no header bar here. The chat tab fills the top bar itself; the other tabs show the Agent's name with a way back to
  // the conversation, and its menu.
  const phone = usePhoneShell()
  const page = agentPageOf(useLocation().pathname)?.page ?? 'chat'
  const [menuOpen, setMenuOpen] = useState(false)
  const otherTab = page === 'chat' ? null : page

  return (
    // One thin header bar (48px) over the conversation: the name with its menu, the status, and at the far right, while the panel beside it
    // is hidden with something open in it, the button that brings it back.
    <div className="flex h-full min-h-0 flex-col">
      <header
        data-agent-header
        className={cn(
          'flex h-12 shrink-0 items-center gap-3 border-b border-hairline bg-surface-canvas px-3.5 nav:px-6',
          desktop && 'window-drag',
          barLeadClass,
          phone && 'hidden',
        )}
      >
        <div data-agent-identity className="flex min-w-0 flex-1 items-center gap-2">
          <RuntimeMark runtime={agent.runtime} />
          <h1 title={agent.name} className="min-w-0 truncate text-[16px] leading-6 font-semibold tracking-[-0.01em] text-ink">
            {agent.name}
          </h1>
          {agent.isManager && <ManagerBadge size="sm" className="shrink-0" />}
          <AgentHeaderMenu key={agent.id} agent={agent} scope={scope} className="window-no-drag -mx-1" />
          <StatusDot state={statusState} />
        </div>
        <PanelShowButton />
      </header>
      {phone && otherTab && (
        <>
          <PhoneBar
            priority={1}
            back={{ to: agentPath(scope, agent.id, 'chat'), label: t.shell.phone.agent.backToChat }}
            title={agent.name}
            titleLabel={t.shell.phone.agent.menuLabel(agent.name)}
            subtitle={t.agents.tabs[otherTab]}
            onTitle={() => setMenuOpen(true)}
            titleOpen={menuOpen}
          />
          <AgentMenu agent={agent} scope={scope} tab={otherTab} open={menuOpen} onOpenChange={setMenuOpen} runner={<RunnerChip agent={agent} />} />
        </>
      )}
      <Sheet className="flex-1">
        {sleeping && sleeping.wakeAt && (
          <div className="shrink-0 border-b border-hairline bg-surface-subtle/70 px-3.5 py-2 nav:px-6">
            <SleepUntil compact at={sleeping.wakeAt} reason={sleeping.reason} />
          </div>
        )}
        {refreshError !== null && <ErrorAlert error={refreshError} className="mx-3.5 mt-3 w-auto nav:mx-6" />}
        <div className="min-h-0 flex-1">
          {/* Remount the tabs per Agent: drafts, dialogs, live status and scroll position must not carry over to another Agent. */}
          <Outlet key={agent.id} context={{ agent, reportLiveStatus } satisfies AgentOutletContext} />
        </div>
      </Sheet>
    </div>
  )
}

export function AgentDetail() {
  const { agentId = '' } = useParams()
  const location = useLocation()
  const scope = useScope()
  const projects = useProjects()
  const agent = useAgent(agentId)
  // The live status handed over by the conversation, recorded together with the Agent it belongs to, so that switching Agents never uses
  // the previous Agent's status.
  const [live, setLive] = useState<{ agentId: string; state: AgentStickerState } | null>(null)
  const reportLiveStatus = useCallback((state: AgentStickerState | null) => setLive(state ? { agentId, state } : null), [agentId])

  if (isNotFound(agent.error)) {
    // The phone app would open on it again next time.
    lastChat.clear(location.pathname)
    return (
      <>
        <BarlessTop />
        <p className="px-6 py-7 text-[15px] text-ink-500" role="status">
          {t.agents.notFound}
        </p>
      </>
    )
  }
  // Once data exists, a failed background refresh is only reported above the tab panel; the tab content is not unmounted, so
  // unsaved edits are not lost.
  if (!agent.data) {
    return (
      <>
        <BarlessTop />
        {agent.isError ? <ErrorAlert error={agent.error} className="mx-6 my-7 w-auto" /> : <p className="px-6 py-7 text-[15px] text-ink-500">{t.common.loading}</p>}
      </>
    )
  }

  // When the project or platform in the URL doesn't match where the Agent actually belongs, switch to the URL where it actually
  // lives, keeping the tab, query parameters and hash unchanged.
  const actual = projects.data ? agentScope(agent.data, projects.data.projects) : null
  if (actual && !sameScope(actual, scope)) {
    const target = agentPath(actual, agentId, agentPageOf(location.pathname)?.page ?? undefined)
    return <Navigate replace to={`${target}${location.search}${location.hash}`} />
  }

  return (
    <AgentDetailView
      agent={agent.data}
      scope={scope}
      refreshError={agent.isError ? agent.error : null}
      live={live?.agentId === agentId ? live.state : null}
      reportLiveStatus={reportLiveStatus}
    />
  )
}
