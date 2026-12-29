import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { ChevronRightIcon, FolderIcon, InboxIcon, LayersIcon, MessageSquareIcon, RotateCcwIcon, SlidersHorizontalIcon, SquareTerminalIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { useInboxPending } from '@/api/console-inbox'
import { useAgents } from '@/api/queries'
import { useTerminalAccess } from '@/api/terminal'
import { AgentAvatar } from '@/components/AgentAvatar'
import { ManagerFlag } from '@/components/ManagerBadge'
import { RuntimeMark } from '@/components/RuntimeBadge'
import { AgentAddress } from '@/features/agents/AgentAddress'
import { BackgroundTaskList, type BackgroundStopper, type TaskOrigin } from '@/features/chat/BackgroundTasks'
import { t } from '@/i18n'
import { agentMood } from '@/lib/agent-mood'
import { useRuntimeLookup } from '@/lib/runtime'
import { agentPath, PLATFORM, type AgentTab, type Scope } from '@/lib/scope'
import { cn } from '@/lib/utils'

const text = t.shell.phone.agent

type Task = Schemas['BackgroundTask']

export interface AgentMenuBackground {
  tasks: Task[]
  stopper: BackgroundStopper
  origin?: (task: Task) => TaskOrigin | null
}

const rowClass =
  'flex min-h-[50px] w-full min-w-0 cursor-pointer items-center gap-3 px-4 py-1.5 text-left text-ink no-underline outline-none transition-colors active:bg-surface-active focus-visible:shadow-focus'

function RowIcon({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden="true" className="inline-flex size-8 shrink-0 items-center justify-center rounded-ticket bg-surface-control text-ink [box-shadow:inset_0_0_0_1px_var(--hairline)]">
      {children}
    </span>
  )
}

// The current Agent's menu, dropped from its name in the phone top bar: the other Agents of the same project (one tap switches),
// the model and approval mode, the background tasks, the terminal, starting a new session, its other pages and its address.
export function AgentMenu({
  id,
  agent,
  scope,
  tab = 'chat',
  open,
  onOpenChange,
  runner,
  background,
  onNewSession,
}: {
  id?: string
  agent: Schemas['Agent']
  scope: Scope
  tab?: AgentTab
  open: boolean
  onOpenChange: (open: boolean) => void
  // The runtime, model, thinking and approval mode chips (the chat page's runner chip).
  runner?: ReactNode
  background?: AgentMenuBackground
  onNewSession?: () => void
}) {
  const [showTasks, setShowTasks] = useState(false)
  const runtimes = useRuntimeLookup()
  const peers = useAgents(scope.kind === 'project' ? scope.project.id : PLATFORM)
  const pending = useInboxPending().data
  const terminal = useTerminalAccess(open)
  const waiting = new Set(
    (pending?.questions ?? []).flatMap((item) => (item.message.task === null && item.message.from.kind === 'agent' && item.message.from.id ? [item.message.from.id] : [])),
  )
  const others = (peers.data?.agents ?? []).filter((peer) => peer.id !== agent.id)
  const listed = peers.data?.agents.find((peer) => peer.id === agent.id)
  const close = () => onOpenChange(false)
  const tasks = background?.tasks ?? []
  const pages: { key: AgentTab; label: string; icon: ReactNode }[] = [
    { key: 'chat', label: t.agents.tabs.chat, icon: <MessageSquareIcon aria-hidden="true" className="size-4" strokeWidth={2.2} /> },
    { key: 'config', label: t.agents.tabs.config, icon: <SlidersHorizontalIcon aria-hidden="true" className="size-4" strokeWidth={2.2} /> },
    { key: 'folder', label: t.agents.tabs.folder, icon: <FolderIcon aria-hidden="true" className="size-4" strokeWidth={2.2} /> },
    { key: 'inbox', label: t.agents.tabs.inbox, icon: <InboxIcon aria-hidden="true" className="size-4" strokeWidth={2.2} /> },
  ]

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) setShowTasks(false)
        onOpenChange(next)
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-x-0 top-[52px] bottom-0 z-40 bg-black/35" />
        <DialogPrimitive.Content
          id={id}
          data-agent-menu
          aria-describedby={undefined}
          className="fixed inset-x-2 top-[56px] z-50 flex max-h-[calc(100dvh-68px)] flex-col overflow-hidden rounded-dialog border border-hairline-strong bg-surface-elevated text-ink shadow-dialog outline-none"
        >
          <div className="min-h-0 overflow-y-auto overscroll-contain">
            <div className="flex items-center gap-3 px-4 pt-3.5 pb-3">
              <AgentAvatar id={agent.id} size="lg" mood={listed ? agentMood(listed) : agent.busy ? 'busy' : 'idle'} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <DialogPrimitive.Title className="truncate text-[17px] leading-6 font-semibold">{agent.name}</DialogPrimitive.Title>
                <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-ink-500">
                  <RuntimeMark runtime={agent.runtime} />
                  <span className="truncate">{runtimes.name(agent.runtime)}</span>
                  {agent.isManager && (
                    <span className="inline-flex shrink-0 items-center gap-1">
                      · <ManagerFlag className="size-3" />
                      {t.agents.manager}
                    </span>
                  )}
                </span>
              </span>
            </div>

            {others.length > 0 && (
              <div className="border-y border-hairline bg-surface-subtle px-4 py-2.5">
                <p className="mb-1.5 text-[11.5px] font-semibold tracking-[0.05em] text-ink-500 uppercase">
                  {scope.kind === 'project' ? text.sameProject : text.samePlatform}
                </p>
                <ul className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
                  {others.map((peer) => (
                    <li key={peer.id} className="shrink-0">
                      <Link
                        to={agentPath(scope, peer.id, 'chat')}
                        onClick={close}
                        className="inline-flex h-9 items-center gap-2 rounded-full border border-hairline-strong bg-surface-control pr-3 pl-2 text-[14px] font-medium text-ink no-underline outline-none active:bg-surface-active focus-visible:shadow-focus"
                      >
                        <AgentAvatar id={peer.id} size="sm" mood={agentMood(peer)} />
                        <span className="max-w-[160px] truncate">{peer.name}</span>
                        {waiting.has(peer.id) && (
                          <span className="size-2 shrink-0 rounded-full bg-attention [box-shadow:0_0_0_1.5px_var(--attention-ring)]">
                            <span className="sr-only">{t.shell.phone.approveLabel(peer.name)}</span>
                          </span>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-col py-1">
              {runner && (
                <div data-agent-menu-runner className="flex flex-col gap-1.5 px-4 pt-2 pb-2.5">
                  <span className="text-[12px] font-semibold text-ink-500">{text.run}</span>
                  <div className="-ml-1 flex min-w-0 flex-wrap items-center">{runner}</div>
                </div>
              )}
              {background && (
                <>
                  <button type="button" aria-expanded={showTasks} onClick={() => setShowTasks((value) => !value)} className={rowClass}>
                    <RowIcon>
                      <LayersIcon className="size-[17px]" strokeWidth={2} />
                    </RowIcon>
                    <span className="min-w-0 flex-1 text-[15.5px] leading-5 font-semibold">{text.background}</span>
                    <span
                      className={cn(
                        'shrink-0 text-[13.5px] font-semibold',
                        tasks.length > 0 ? 'rounded-full bg-tint-blue px-2 leading-6 text-cta-bg' : 'font-medium text-ink-500',
                      )}
                    >
                      {text.backgroundCount(tasks.length)}
                    </span>
                    <ChevronRightIcon aria-hidden="true" className={cn('size-4 shrink-0 text-ink-500 transition-transform', showTasks && 'rotate-90')} strokeWidth={2.4} />
                  </button>
                  {showTasks && (
                    <div className="mx-3 mb-1 overflow-hidden rounded-card border border-hairline">
                      <BackgroundTaskList tasks={tasks} stopper={background.stopper} origin={background.origin} onNavigate={close} />
                    </div>
                  )}
                </>
              )}
              {terminal.data?.allowed && tab !== 'terminal' && (
                <Link to={agentPath(scope, agent.id, 'terminal')} onClick={close} className={rowClass}>
                  <RowIcon>
                    <SquareTerminalIcon className="size-[17px]" strokeWidth={2} />
                  </RowIcon>
                  <span className="min-w-0 flex-1 text-[15.5px] leading-5 font-semibold">{text.terminal}</span>
                  <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-ink-500" strokeWidth={2.4} />
                </Link>
              )}
              {onNewSession && (
                <button
                  type="button"
                  onClick={() => {
                    close()
                    onNewSession()
                  }}
                  className={rowClass}
                >
                  <RowIcon>
                    <RotateCcwIcon className="size-[17px]" strokeWidth={2} />
                  </RowIcon>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-[15.5px] leading-5 font-semibold">{text.newSession}</span>
                    <span className="text-[12.5px] leading-4 text-ink-500">{text.newSessionHint}</span>
                  </span>
                  <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-ink-500" strokeWidth={2.4} />
                </button>
              )}
            </div>

            <nav aria-label={agent.name} className="grid grid-cols-3 gap-2 border-t border-hairline px-4 py-3">
              {pages
                .filter((page) => page.key !== tab)
                .map((page) => (
                  <Link
                    key={page.key}
                    to={agentPath(scope, agent.id, page.key)}
                    onClick={close}
                    className="inline-flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-ticket border border-hairline-strong bg-surface-control px-2 text-[14px] font-semibold text-ink no-underline outline-none active:bg-surface-active focus-visible:shadow-focus"
                  >
                    {page.icon}
                    <span className="truncate">{page.label}</span>
                  </Link>
                ))}
            </nav>

            <div className="flex min-w-0 items-center gap-2 border-t border-hairline px-4 py-2 text-[12.5px] text-ink-500">
              <span className="shrink-0">{text.address}</span>
              <span className="min-w-0 flex-1">
                <AgentAddress address={agent.address} showSrLabel={false} />
              </span>
            </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
