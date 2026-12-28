import { useId, useState, type ReactNode, type Ref } from 'react'
import { Link, useNavigate } from 'react-router'
import { DropdownMenu } from 'radix-ui'
import { ChevronDownIcon, ChevronRightIcon, MoreHorizontal } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { tasksPath } from '@/api/tasks'
import { AgentAvatar } from '@/components/AgentAvatar'
import { NavIcon } from '@/components/NavIcon'
import { ErrorAlert } from '@/components/ErrorAlert'
import { AgentRow } from '@/features/agents/AgentList'
import { t } from '@/i18n'
import { navMenuContentClass, navMenuItemClass } from '@/lib/nav-row'
import { projectBase, type Scope } from '@/lib/scope'
import { cn } from '@/lib/utils'
import { dragHandleProps } from '../sidebar-drag'
import { agentRowState, type UnreadNote } from './row-state'
import { DropLine, MoveItems } from './TreeParts'
import { agentList, PROJECTS, type SidebarReorder } from './use-left-tree'

const text = t.shell
const words = t.leftSide

export const headingButtonClass =
  'inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-sidebar-muted outline-none hover:text-sidebar-fg focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-40'

// The Agents of a project, or of the platform, as rows in the person's order.
export function AgentRows({
  agents,
  scope,
  scopeKey,
  label,
  labelledBy,
  unread,
  now,
  currentAgentId,
  rowRef,
  reorder,
  onSelect,
}: {
  agents: Schemas['AgentListItem'][]
  scope: Scope
  scopeKey: string
  label?: string
  labelledBy?: string
  unread: ReadonlyMap<string, UnreadNote>
  now: number
  currentAgentId: string | null
  rowRef: Ref<HTMLAnchorElement>
  reorder: SidebarReorder
  onSelect?: () => void
}) {
  const list = agentList(scopeKey)
  return (
    <ul aria-label={label} aria-labelledby={labelledBy} className="relative">
      {agents.map((agent, index) => {
        const current = agent.id === currentAgentId
        return (
          <AgentRow
            key={agent.id}
            agent={agent}
            scope={scope}
            state={agentRowState(agent, unread.get(agent.id))}
            now={now}
            current={current}
            onSelect={onSelect}
            rowRef={current ? rowRef : undefined}
            dragging={reorder.drag?.list === list && reorder.drag.from === index}
            handle={dragHandleProps(reorder.canDrag, (event) => reorder.start(event, list, index))}
            menu={<MoveItems reorder={reorder} list={list} index={index} count={agents.length} />}
          />
        )
      })}
      <DropLine drag={reorder.drag} list={list} />
    </ul>
  )
}

// A project on the left side: its heading (the arrow folds it, the name opens its home), then its tasks under way and its Agents.
// Folded, it shows the faces of its first Agents, and an amber dot while something in it waits for the person.
export function ProjectSection({
  project,
  index,
  count,
  reorder,
  expanded,
  current,
  loading,
  error,
  empty,
  waits,
  waitingAgents,
  reachable,
  rowRef,
  onToggle,
  onCreateAgent,
  onSelect,
  children,
}: {
  project: Schemas['Project']
  // Its place among the projects, and how many there are.
  index: number
  count: number
  reorder: SidebarReorder
  expanded: boolean
  // The page is the project's own (not an Agent's or a task's row).
  current: boolean
  loading: boolean
  error: unknown
  empty: boolean
  // Something in the project waits for the person.
  waits: boolean
  waitingAgents: ReadonlySet<string>
  reachable: boolean
  rowRef: Ref<HTMLAnchorElement>
  onToggle: (projectId: string) => void
  onCreateAgent: (project: Schemas['Project']) => void
  onSelect?: () => void
  children: ReactNode
}) {
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = useState(false)
  const panelId = useId()
  const go = (to: string) => {
    onSelect?.()
    void navigate(to)
  }
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon
  return (
    <li data-reorder-item className={cn('min-w-0 pt-4 first:pt-0', reorder.drag?.list === PROJECTS && reorder.drag.from === index && 'opacity-40')}>
      <div
        {...dragHandleProps(reorder.canDrag, (event) => reorder.start(event, PROJECTS, index))}
        className={cn(
          'group/proj relative flex h-8 min-w-0 items-center rounded-[8px] px-2 text-[13px] leading-5 font-semibold text-sidebar-fg',
          current ? 'bg-sidebar-active-bg [box-shadow:inset_0_0_0_1px_var(--sheet-edge)]' : menuOpen ? 'bg-sidebar-hover' : 'hover:bg-sidebar-hover',
        )}
      >
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          aria-label={expanded ? text.tree.collapseProject(project.name) : text.tree.expandProject(project.name)}
          onClick={() => onToggle(project.id)}
          className="-ml-1 grid size-6 shrink-0 cursor-pointer place-items-center rounded-[4px] text-sidebar-group outline-none hover:text-sidebar-fg focus-visible:shadow-focus"
        >
          {/* A folder while it is open, as in the sketch; the arrow comes with the pointer or the focus, and stays while it is folded. */}
          {expanded && <NavIcon name="folder" className="size-4 [stroke-width:1.75] group-hover/proj:hidden group-focus-within/proj:hidden" />}
          <Chevron aria-hidden="true" className={cn('size-4', expanded && 'hidden group-hover/proj:block group-focus-within/proj:block')} strokeWidth={1.75} />
        </button>
        <Link
          ref={current ? rowRef : undefined}
          to={projectBase(project.name)}
          onClick={onSelect}
          aria-current={current ? 'page' : undefined}
          title={project.name}
          className="ml-1 min-w-0 flex-1 truncate rounded-[4px] outline-none focus-visible:shadow-focus"
        >
          {project.name}
        </Link>
        {!expanded && (
          <span className={cn('ml-2 flex shrink-0 items-center gap-2 group-hover/proj:invisible group-focus-within/proj:invisible', menuOpen && 'invisible')}>
            {waits && (
              <span data-project-waits title={words.project.waits} className="inline-flex">
                <span aria-hidden="true" className="size-2 rounded-full bg-attention-text" />
                <span className="sr-only">{words.project.waits}</span>
              </span>
            )}
            {project.firstAgentIds.length > 0 ? (
              <span data-project-faces title={words.project.agents(project.agentCount)} className="flex items-center">
                <span className="sr-only">{words.project.agents(project.agentCount)}</span>
                {project.firstAgentIds.map((id, at) => (
                  <AgentAvatar key={id} id={id} size="xs" mood={waitingAgents.has(id) ? 'wait' : 'idle'} className={cn(at > 0 && '-ml-1')} />
                ))}
              </span>
            ) : (
              project.agentCount > 0 && (
                <span title={words.project.agents(project.agentCount)} className="text-[12px] leading-4 font-normal text-sidebar-group tabular-nums">
                  {project.agentCount}
                </span>
              )
            )}
          </span>
        )}
        <div
          className={cn(
            'absolute top-1 right-1 flex items-center transition-opacity',
            menuOpen ? 'opacity-100' : 'pointer-events-none opacity-0 group-hover/proj:pointer-events-auto group-hover/proj:opacity-100 group-focus-within/proj:pointer-events-auto group-focus-within/proj:opacity-100',
            current ? 'bg-sidebar-active-bg' : 'bg-sidebar-hover',
          )}
        >
          <button
            type="button"
            aria-label={text.tree.newAgentIn(project.name)}
            title={text.tree.newAgentIn(project.name)}
            disabled={!reachable}
            onClick={() => onCreateAgent(project)}
            className={headingButtonClass}
          >
            <NavIcon name="plus" className="size-3.5 [stroke-width:2.2]" />
          </button>
          <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenu.Trigger asChild>
              <button type="button" aria-label={text.tree.projectActions(project.name)} title={text.tree.projectActions(project.name)} className={headingButtonClass}>
                <MoreHorizontal aria-hidden="true" className="size-3.5" strokeWidth={2.2} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content side="bottom" align="end" sideOffset={4} collisionPadding={8} className={navMenuContentClass}>
                <DropdownMenu.Item onSelect={() => go(tasksPath(project.name))} className={navMenuItemClass}>
                  <NavIcon name="tasks" className="size-4 text-ink-500 [stroke-width:1.9]" />
                  <span>{text.items.tasks}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => go(`${projectBase(project.name)}/folder`)} className={navMenuItemClass}>
                  <NavIcon name="folder" className="size-4 text-ink-500 [stroke-width:1.9]" />
                  <span>{text.items.folder}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => go(`${projectBase(project.name)}/settings`)} className={navMenuItemClass}>
                  <NavIcon name="projectSettings" className="size-4 text-ink-500 [stroke-width:1.9]" />
                  <span>{text.items.projectSettings}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Separator className="my-1 h-px bg-hairline" />
                <DropdownMenu.Item disabled={!reachable} onSelect={() => onCreateAgent(project)} className={navMenuItemClass}>
                  <NavIcon name="plus" className="size-4 text-ink-500 [stroke-width:2.2]" />
                  <span>{t.agents.create}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Separator className="my-1 h-px bg-hairline" />
                <MoveItems reorder={reorder} list={PROJECTS} index={index} count={count} />
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </div>
      {expanded && (
        <div id={panelId} className="grid min-w-0 gap-3">
          {children}
          {loading && <p className="px-2 pt-2 pl-[52px] text-[12px] leading-4 text-sidebar-muted">{t.common.loading}</p>}
          {error ? <ErrorAlert error={error} className="text-[13px]" /> : null}
          {empty && <p className="px-2 pt-2 pl-[52px] text-[12px] leading-4 text-sidebar-muted">{t.agents.empty}</p>}
        </div>
      )}
    </li>
  )
}
