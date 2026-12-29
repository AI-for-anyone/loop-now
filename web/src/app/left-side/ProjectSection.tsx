import { useId, useState, type ReactNode, type Ref } from 'react'
import { Link, useNavigate } from 'react-router'
import { DropdownMenu } from 'radix-ui'
import { ChevronDownIcon, ChevronRightIcon, MoreHorizontal } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { tasksPath } from '@/api/tasks'
import { NavIcon } from '@/components/NavIcon'
import { ErrorAlert } from '@/components/ErrorAlert'
import { AgentRow } from '@/features/agents/AgentList'
import { t } from '@/i18n'
import { navMenuContentClass, navMenuItemClass } from '@/lib/nav-row'
import { projectBase, type Scope } from '@/lib/scope'
import { cn } from '@/lib/utils'
import { dragHandleProps } from '../sidebar-drag'
import { moveKeyProps } from './move-keys'
import { agentRowState, type UnreadNote } from './row-state'
import { headingClass, treeListClass } from './side-row'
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
  moveItems,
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
  // Whether the ⋯ menus offer Move up / Move down.
  moveItems: boolean
  onSelect?: () => void
}) {
  const list = agentList(scopeKey)
  return (
    <ul aria-label={label} aria-labelledby={labelledBy} className={treeListClass}>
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
            last={index === agents.length - 1}
            onSelect={onSelect}
            rowRef={current ? rowRef : undefined}
            dragging={reorder.drag?.list === list && reorder.drag.from === index}
            handle={{ ...dragHandleProps(reorder.canDrag, (event) => reorder.start(event, list, index)), ...moveKeyProps(reorder, list, index) }}
            menu={moveItems && <MoveItems reorder={reorder} list={list} index={index} count={agents.length} />}
          />
        )
      })}
      <DropLine drag={reorder.drag} list={list} />
    </ul>
  )
}

// A project on the left side: its heading (the arrow folds it, the name opens its home), then its tasks under way, its drawings and its
// Agents.
// Folded, it shows how many Agents it has, and an amber dot while something in it waits for the person.
export function ProjectSection({
  project,
  index,
  count,
  reorder,
  moveItems,
  expanded,
  apart,
  current,
  loading,
  error,
  empty,
  waits,
  reachable,
  rowRef,
  onToggle,
  onCreateAgent,
  onCreateDrawing,
  onCreateProgress,
  onSelect,
  children,
}: {
  project: Schemas['Project']
  // Its place among the projects, and how many there are.
  index: number
  count: number
  reorder: SidebarReorder
  // Whether the ⋯ menu offers Move up / Move down.
  moveItems: boolean
  expanded: boolean
  // A little space above it: the project before it is open, and its last Agent is not one of this heading's rows.
  apart: boolean
  // The page is the project's own (not an Agent's or a task's row).
  current: boolean
  loading: boolean
  error: unknown
  empty: boolean
  // Something in the project waits for the person.
  waits: boolean
  reachable: boolean
  rowRef: Ref<HTMLAnchorElement>
  onToggle: (projectId: string) => void
  onCreateAgent: (project: Schemas['Project']) => void
  onCreateDrawing: (projectId: string) => void
  // Undefined while the project has a progress drawing, or nobody knows yet.
  onCreateProgress?: (projectId: string) => void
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
    <li data-reorder-item className={cn('min-w-0', apart && 'pt-2', reorder.drag?.list === PROJECTS && reorder.drag.from === index && 'opacity-40')}>
      <div
        {...dragHandleProps(reorder.canDrag, (event) => reorder.start(event, PROJECTS, index))}
        // On a touch screen, where nothing hovers, the buttons are always there and have room of their own.
        className={cn('group/proj relative pointer-coarse:pr-[60px]', headingClass, current ? 'bg-sidebar-active-bg' : menuOpen ? 'bg-sidebar-hover' : 'hover:bg-sidebar-hover')}
      >
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          aria-label={expanded ? text.tree.collapseProject(project.name) : text.tree.expandProject(project.name)}
          onClick={() => onToggle(project.id)}
          className="-m-1 grid size-6 cursor-pointer place-items-center rounded-[4px] text-sidebar-group outline-none hover:text-sidebar-fg focus-visible:shadow-focus"
        >
          <Chevron aria-hidden="true" className="size-3.5" strokeWidth={2} />
        </button>
        <Link
          ref={current ? rowRef : undefined}
          to={projectBase(project.name)}
          onClick={onSelect}
          aria-current={current ? 'page' : undefined}
          title={project.name}
          {...moveKeyProps(reorder, PROJECTS, index)}
          // The buttons that come up at the right leave it the rest of the heading.
          className={cn(
            'min-w-0 truncate rounded-[4px] outline-none focus-visible:shadow-focus group-hover/proj:pr-[52px] group-has-[:focus-visible]/proj:pr-[52px]',
            menuOpen && 'pr-[52px]',
          )}
        >
          {project.name}
        </Link>
        {!expanded && (
          <span className={cn('flex items-center gap-2 group-hover/proj:hidden group-has-[:focus-visible]/proj:hidden', menuOpen && 'hidden')}>
            {waits && (
              <span data-project-waits title={words.project.waits} className="inline-flex">
                <span aria-hidden="true" className="size-2 rounded-full bg-attention-dot" />
                <span className="sr-only">{words.project.waits}</span>
              </span>
            )}
            {project.agentCount > 0 && (
              <span data-project-count title={words.project.agents(project.agentCount)} className="min-w-4 text-center text-[12px] leading-4 font-normal text-sidebar-group tabular-nums">
                {project.agentCount}
              </span>
            )}
          </span>
        )}
        <div
          className={cn(
            'absolute top-1 right-1 flex items-center transition-opacity',
            menuOpen ? 'opacity-100' : 'pointer-events-none opacity-0 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 group-hover/proj:pointer-events-auto group-hover/proj:opacity-100 group-has-[:focus-visible]/proj:pointer-events-auto group-has-[:focus-visible]/proj:opacity-100',
            current ? 'bg-sidebar-active-bg' : 'bg-sidebar-hover pointer-coarse:bg-transparent',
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
                <DropdownMenu.Item disabled={!reachable} onSelect={() => onCreateDrawing(project.id)} className={navMenuItemClass}>
                  <NavIcon name="plus" className="size-4 text-ink-500 [stroke-width:2.2]" />
                  <span>{t.drawings.create}</span>
                </DropdownMenu.Item>
                {onCreateProgress && (
                  <DropdownMenu.Item disabled={!reachable} onSelect={() => onCreateProgress(project.id)} className={navMenuItemClass}>
                    <NavIcon name="plus" className="size-4 text-ink-500 [stroke-width:2.2]" />
                    <span>{t.drawings.createProgress}</span>
                  </DropdownMenu.Item>
                )}
                {moveItems && (
                  <>
                    <DropdownMenu.Separator className="my-1 h-px bg-hairline" />
                    <MoveItems reorder={reorder} list={PROJECTS} index={index} count={count} />
                  </>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </div>
      {expanded && (
        <div id={panelId} className="grid min-w-0">
          {children}
          {loading && <p className="py-2 pr-2 pl-7 text-[12px] leading-4 text-sidebar-muted">{t.common.loading}</p>}
          {error ? <ErrorAlert error={error} className="text-[13px]" /> : null}
          {empty && <p className="py-2 pr-2 pl-7 text-[12px] leading-4 text-sidebar-muted">{t.agents.empty}</p>}
        </div>
      )}
    </li>
  )
}
