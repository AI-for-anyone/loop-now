import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent, type ReactNode, type Ref } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { DropdownMenu } from 'radix-ui'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRight,
  Folder,
  FolderOpen,
  LayoutGridIcon,
  ListChecksIcon,
  MoreHorizontal,
  PanelLeftClose,
  SettingsIcon,
} from 'lucide-react'
import { reachability, type ApiError, type Schemas } from '@/api/client'
import { pendingTotal, useInboxPending, type PendingCounts } from '@/api/console-inbox'
import { moveItem, useAgents, useReorderAgents, useReorderProjects, useScopeAgentsList } from '@/api/queries'
import { tasksPath, useAllProjectTaskCounts, useTaskList } from '@/api/tasks'
import { useTerminalAccess } from '@/api/terminal'
import { BrandWordmark } from '@/components/BrandWordmark'
import { ErrorAlert } from '@/components/ErrorAlert'
import { NavIcon, type NavIconName } from '@/components/NavIcon'
import { matchesAgent } from '@/features/agents/agent-filter'
import { AgentRow, SidebarSkeleton } from '@/features/agents/AgentList'
import { CreateAgentDialog } from '@/features/agents/CreateAgentDialog'
import { mac } from '@/features/chat/composer-style'
import { PendingBadge } from '@/features/console-inbox/PendingBadge'
import { hasInsetTitleBar } from '@/features/desktop/desktop'
import { UpdateNotice } from '@/features/desktop/UpdateNotice'
import { CreateProjectDialog } from '@/features/projects/CreateProjectDialog'
import { PhoneComputerCard } from '@/features/phone/PhoneComputerCard'
import { ActiveTaskBadge } from '@/features/tasks/ActiveTaskBadge'
import { TaskBadge } from '@/features/tasks/TaskBadge'
import { t } from '@/i18n'
import { isUnreachable } from '@/lib/errors'
import { navAddClass, navGroupClass, navMenuContentClass, navMenuItemClass, navRowClass } from '@/lib/nav-row'
import { PLATFORM, projectBase, urlProjectName, type Scope, type ScopeKey } from '@/lib/scope'
import { toastStore } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { ConnectionStatus } from './ConnectionStatus'
import { dragHandleProps, isNoMove, useSidebarDrag, type SidebarDrag } from './sidebar-drag'
import { readExpandedProjects, writeExpandedProjects } from './sidebar-tree-state'
import { UserMenu } from './UserMenu'

const text = t.shell

function NavItem({
  to,
  icon,
  label,
  current,
  badge,
  onClick,
}: {
  to: string
  icon: NavIconName
  label: string
  current: boolean
  badge?: ReactNode
  onClick?: () => void
}) {
  return (
    <Link to={to} onClick={onClick} aria-current={current ? 'page' : undefined} className={navRowClass(current, 'nav')}>
      <NavIcon name={icon} />
      <span title={label} className="min-w-0 flex-1 truncate">
        {label}
      </span>
      {badge}
    </Link>
  )
}

// Parse where the current URL sits in the tree: top-level Overview/Tasks, a project page, a project Agent, or a platform Agent.
function routeLocation(pathname: string) {
  const parts = pathname.split('/').filter(Boolean)
  const projectName = urlProjectName(pathname)
  const projectAgentId = projectName !== null && parts[2] === 'agents' ? (parts[3] ?? null) : null
  const platformAgentId = parts[0] === 'platform' && parts[1] === 'agents' ? (parts[2] ?? null) : null
  return {
    overview: pathname === '/',
    allTasks: pathname === '/tasks',
    terminal: pathname === '/terminal' || pathname.startsWith('/terminal/'),
    projectName,
    projectAgentId,
    platformAgentId,
  }
}

const sumPending = (rows: readonly PendingCounts[]): PendingCounts => ({
  questions: rows.reduce((total, row) => total + row.questions, 0),
  unread: rows.reduce((total, row) => total + row.unread, 0),
})

// Reordering the tree: the drag in progress, whether a drag (a computer, not while searching, the server reachable) or a move from a ⋯
// menu (not while searching, the server reachable) can start, and the move itself. The lists are the projects (PROJECTS) and each
// project's or the platform's Agents (agentList).
type SidebarReorder = {
  drag: SidebarDrag | null
  canDrag: boolean
  canMove: boolean
  start: (event: PointerEvent<HTMLElement>, list: string, index: number) => void
  move: (list: string, from: number, to: number) => void
}

const PROJECTS = 'projects'
const AGENTS = 'agents:'
const agentList = (scope: ScopeKey) => AGENTS + scope

// Where the dragged row would land: a line between two rows of its list (the list element is positioned).
function DropLine({ drag, list }: { drag: SidebarDrag | null; list: string }) {
  if (!drag || drag.list !== list || isNoMove(drag)) return null
  return (
    <li
      aria-hidden="true"
      data-drop-line
      style={{ top: drag.lineTop - 1 }}
      className="pointer-events-none absolute inset-x-0.5 z-10 h-0.5 rounded-full bg-sidebar-fg before:absolute before:-top-[3px] before:-left-1 before:size-2 before:rounded-full before:border-2 before:border-sidebar-fg before:bg-sidebar-bg"
    />
  )
}

// Move up / Move down in a row's ⋯ menu: the way to reorder from the keyboard and on a phone.
function MoveItems({ reorder, list, index, count }: { reorder: SidebarReorder; list: string; index: number; count: number }) {
  return (
    <>
      <DropdownMenu.Item disabled={!reorder.canMove || index <= 0} onSelect={() => reorder.move(list, index, index - 1)} className={navMenuItemClass}>
        <ArrowUpIcon aria-hidden="true" className="size-4 text-ink-500" strokeWidth={1.9} />
        <span>{text.tree.moveUp}</span>
      </DropdownMenu.Item>
      <DropdownMenu.Item
        disabled={!reorder.canMove || index >= count - 1}
        onSelect={() => reorder.move(list, index, index + 1)}
        className={navMenuItemClass}
      >
        <ArrowDownIcon aria-hidden="true" className="size-4 text-ink-500" strokeWidth={1.9} />
        <span>{text.tree.moveDown}</span>
      </DropdownMenu.Item>
    </>
  )
}

function ProjectTreeNode({
  project,
  index,
  count,
  reorder,
  expanded,
  isCurrentProject,
  currentAgentId,
  agents,
  agentsLoading,
  agentsError,
  searching,
  projectPending,
  pendingByAgent,
  approvals,
  phone = false,
  reachable,
  activeRowRef,
  onToggle,
  onCreateAgent,
  onClose,
}: {
  project: Schemas['Project']
  // Its place among the projects, and how many there are.
  index: number
  count: number
  reorder: SidebarReorder
  expanded: boolean
  isCurrentProject: boolean
  currentAgentId: string | null
  agents: Schemas['AgentListItem'][]
  agentsLoading: boolean
  agentsError: unknown
  searching: boolean
  projectPending: PendingCounts | undefined
  pendingByAgent: ReadonlyMap<string, PendingCounts>
  // Agents with an approval waiting (marked in the phone drawer).
  approvals?: ReadonlySet<string>
  // The phone drawer: taller rows, and the project's actions always shown (there is no hover).
  phone?: boolean
  reachable: boolean
  activeRowRef: Ref<HTMLAnchorElement>
  onToggle: (projectId: string) => void
  onCreateAgent: (project: Schemas['Project']) => void
  onClose?: () => void
}) {
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = useState(false)
  const agentsPanelId = useId()
  const scope: Scope = { kind: 'project', project }
  const hasPending = pendingTotal(projectPending) > 0
  const showRestingIndicator = phone ? hasPending : hasPending || !expanded
  const agentsListKey = agentList(project.id)

  const go = (to: string) => {
    onClose?.()
    void navigate(to)
  }

  return (
    <li data-reorder-item className={cn('min-w-0', reorder.drag?.list === PROJECTS && reorder.drag.from === index && 'opacity-40')}>
      <div
        {...dragHandleProps(reorder.canDrag, (event) => reorder.start(event, PROJECTS, index))}
        className={cn(
          'group/proj relative flex min-w-0 items-center gap-1 rounded-ticket border border-transparent pr-1.5 pl-1 transition-colors',
          phone ? 'h-11' : 'h-[34px]',
          isCurrentProject
            ? 'bg-sidebar-active-bg font-semibold text-sidebar-active-fg shadow-surface'
            : 'font-semibold text-sidebar-fg hover:bg-sidebar-hover',
          menuOpen && !isCurrentProject && 'bg-sidebar-hover',
        )}
      >
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={agentsPanelId}
          aria-label={expanded ? text.tree.collapseProject(project.name) : text.tree.expandProject(project.name)}
          onClick={() => onToggle(project.id)}
          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-sidebar-group transition-colors outline-none hover:bg-sidebar-control-bg/70 hover:text-sidebar-fg focus-visible:shadow-focus"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn('size-3.5 transition-transform duration-150', expanded && 'rotate-90')}
            strokeWidth={2}
          />
        </button>

        <Link
          ref={isCurrentProject ? activeRowRef : undefined}
          to={projectBase(project.name)}
          onClick={onClose}
          aria-current={isCurrentProject ? 'page' : undefined}
          className={cn('flex min-w-0 flex-1 items-center gap-1.5 rounded-sm py-1 leading-none outline-none focus-visible:shadow-focus', phone ? 'text-[15px]' : 'text-[14.5px]')}
        >
          {expanded ? (
            <FolderOpen aria-hidden="true" className="size-4 shrink-0 opacity-85" strokeWidth={1.8} />
          ) : (
            <Folder aria-hidden="true" className="size-4 shrink-0 opacity-85" strokeWidth={1.8} />
          )}
          <span title={project.name} className="min-w-0 flex-1 truncate">
            {project.name}
          </span>
        </Link>

        {showRestingIndicator && (
          <span
            className={cn(
              'flex shrink-0 items-center transition-opacity',
              !phone && 'group-hover/proj:invisible group-focus-within/proj:invisible',
              !phone && menuOpen && 'invisible',
            )}
          >
            {hasPending ? (
              <PendingBadge sticker counts={projectPending} />
            ) : (
              <span className="px-1 text-[12px] font-medium text-sidebar-group tabular-nums">{project.agentCount}</span>
            )}
          </span>
        )}

        <div
          className={cn(
            'flex items-center gap-0.5 rounded-ticket pl-1 transition-opacity',
            phone
              ? 'shrink-0'
              : cn(
                  'absolute top-1/2 right-1 -translate-y-1/2',
                  isCurrentProject ? 'bg-sidebar-active-bg' : menuOpen ? 'bg-sidebar-hover' : 'bg-sidebar-bg group-hover/proj:bg-sidebar-hover',
                  menuOpen ? 'opacity-100' : 'opacity-0 group-hover/proj:opacity-100 group-focus-within/proj:opacity-100',
                ),
          )}
        >
          <button
            type="button"
            aria-label={text.tree.newAgentIn(project.name)}
            title={text.tree.newAgentIn(project.name)}
            disabled={!reachable}
            onClick={() => onCreateAgent(project)}
            className={cn(
              'inline-flex cursor-pointer items-center justify-center rounded-sm text-sidebar-muted transition-colors outline-none hover:bg-sidebar-control-bg/80 hover:text-sidebar-fg focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-40',
              phone ? 'size-9' : 'size-6',
            )}
          >
            <NavIcon name="plus" className="size-3.5 [stroke-width:2.4]" />
          </button>

          <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                aria-label={text.tree.projectActions(project.name)}
                title={text.tree.projectActions(project.name)}
                className={cn(
                  'inline-flex cursor-pointer items-center justify-center rounded-sm text-sidebar-muted transition-colors outline-none hover:bg-sidebar-control-bg/80 hover:text-sidebar-fg focus-visible:shadow-focus',
                  phone ? 'size-9' : 'size-6',
                )}
              >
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
        <div id={agentsPanelId} className="mt-0.5 ml-[13px] flex flex-col gap-0.5 border-l border-sidebar-border pl-2.5">
          {agentsLoading && <p className="px-2 py-1 text-[13px] text-sidebar-muted">{t.common.loading}</p>}
          {agentsError ? <ErrorAlert error={agentsError} className="text-[13px]" /> : null}
          {!agentsLoading && !agentsError && agents.length === 0 && !searching && (
            <p className="px-2 py-1 text-[13px] text-sidebar-muted">{t.agents.empty}</p>
          )}
          {agents.length > 0 && (
            <ul aria-label={text.tree.projectAgents(project.name)} className="relative flex flex-col gap-0.5">
              {agents.map((agent, agentIndex) => {
                const current = agent.id === currentAgentId
                return (
                  <AgentRow
                    key={agent.id}
                    agent={agent}
                    scope={scope}
                    current={current}
                    pending={pendingByAgent.get(agent.id)}
                    approval={phone && approvals?.has(agent.id)}
                    tall={phone}
                    onSelect={onClose}
                    rowRef={current ? activeRowRef : undefined}
                    dragging={reorder.drag?.list === agentsListKey && reorder.drag.from === agentIndex}
                    handle={dragHandleProps(reorder.canDrag, (event) => reorder.start(event, agentsListKey, agentIndex))}
                    menu={<MoveItems reorder={reorder} list={agentsListKey} index={agentIndex} count={agents.length} />}
                  />
                )
              })}
              <DropLine drag={reorder.drag} list={agentsListKey} />
            </ul>
          )}
        </div>
      )}
    </li>
  )
}

// A big tile at the bottom of the phone drawer: an icon over a label, with a badge in its corner.
function PhoneTile({ to, icon, label, current, badge, onClick }: { to: string; icon: ReactNode; label: string; current: boolean; badge?: ReactNode; onClick?: () => void }) {
  return (
    <Link
      to={to}
      onClick={onClick}
      aria-current={current ? 'page' : undefined}
      data-phone-tile
      className={cn(
        'relative flex h-[58px] min-w-0 flex-col items-center justify-center gap-1 rounded-card border text-[13px] font-semibold outline-none transition-colors focus-visible:shadow-focus',
        current
          ? 'border-transparent bg-sidebar-active-bg text-sidebar-active-fg shadow-surface'
          : 'border-sidebar-border bg-sidebar-control-bg text-sidebar-fg active:bg-sidebar-hover',
      )}
    >
      {icon}
      <span className="max-w-full truncate px-1">{label}</span>
      {badge && <span className="absolute top-1 right-1 flex items-center">{badge}</span>}
    </Link>
  )
}

// Codex-style unified sidebar:
// - Top (fixed): 48px header bar, inline tree filter / ⌘K trigger, Overview (all projects) and Tasks (all projects).
// - Middle (the only part that scrolls): collapsible Projects tree with each project's Agents, and a separate Platform Agents group.
// - Bottom (fixed dock): degraded/unreachable connection status pill + the desktop app's downloaded-update notice + UserMenu (account,
//   settings, devices, appearance, platform management).
export function Sidebar({
  projects,
  projectsError,
  searchRef,
  onClose,
  onCollapse,
  onOpenPalette,
  variant,
}: {
  projects: Schemas['Project'][] | undefined
  projectsError?: unknown
  searchRef?: Ref<HTMLInputElement>
  onClose?: () => void
  onCollapse?: () => void
  onOpenPalette?: () => void
  // The phone drawer: the computer and search on top, taller rows, Tasks / Overview / Settings at the bottom under the thumb.
  variant?: 'phone'
}) {
  const phone = variant === 'phone'
  const { pathname } = useLocation()
  const here = routeLocation(pathname)
  const terminalAccess = useTerminalAccess()
  const reachable = useSyncExternalStore(reachability.subscribe, reachability.isReachable)
  const [search, setSearch] = useState('')
  const [creatingAgent, setCreatingAgent] = useState<Scope | null>(null)
  const [creatingProject, setCreatingProject] = useState(false)
  const [treeScrolled, setTreeScrolled] = useState(false)
  const [storedExpanded, setStoredExpanded] = useState<string[] | null>(readExpandedProjects)
  const projectsHeadingId = useId()
  const platformHeadingId = useId()

  const projectList = useMemo(() => projects ?? [], [projects])
  const activeProject = useMemo(
    () => (here.projectName !== null ? projectList.find((p) => p.name === here.projectName) ?? null : null),
    [here.projectName, projectList],
  )
  const activeTargetKey = activeProject
    ? `${activeProject.id}:${here.projectAgentId ?? 'project'}`
    : here.platformAgentId
      ? `platform:${here.platformAgentId}`
      : null

  // On first load (no saved expand state yet), expand only the project of the current page and collapse the rest.
  const persistedExpanded = useMemo(() => {
    if (storedExpanded !== null) return new Set(storedExpanded)
    return new Set(activeProject ? [activeProject.id] : [])
  }, [storedExpanded, activeProject])

  // Auto-expand the active project whenever the user navigates to a new project or Agent target, without fighting manual collapses.
  const lastAutoTargetRef = useRef<string | null>(null)
  useEffect(() => {
    if (!activeProject || !activeTargetKey) {
      lastAutoTargetRef.current = null
      return
    }
    if (lastAutoTargetRef.current === activeTargetKey) return
    lastAutoTargetRef.current = activeTargetKey
    setStoredExpanded((prev) => {
      if (prev === null) return prev
      if (prev.includes(activeProject.id)) return prev
      const next = [...prev, activeProject.id]
      writeExpandedProjects(next)
      return next
    })
  }, [activeProject, activeTargetKey])

  const toggleProject = (projectId: string) => {
    setStoredExpanded((prev) => {
      const base = prev ?? (activeProject ? [activeProject.id] : [])
      const next = base.includes(projectId) ? base.filter((id) => id !== projectId) : [...base, projectId]
      writeExpandedProjects(next)
      return next
    })
  }

  const keyword = search.trim().toLowerCase()
  const searching = keyword.length > 0

  // Fetch Agents for expanded projects, or for every project while searching so collapsed matches can expand automatically.
  const projectAgentEntries = useMemo(
    () => projectList.map((project) => ({ scope: project.id, enabled: searching || persistedExpanded.has(project.id) })),
    [projectList, searching, persistedExpanded],
  )
  const projectAgentQueries = useScopeAgentsList(projectAgentEntries)
  const platformAgentsQuery = useAgents(PLATFORM)

  // Scroll the active project or Agent row into view once it appears for a new route target.
  const activeRowRef = useRef<HTMLAnchorElement | null>(null)
  const scrolledTargetRef = useRef<string | null>(null)
  const activeProjectIndex = activeProject ? projectList.findIndex((p) => p.id === activeProject.id) : -1
  const activeProjectAgentsCount =
    activeProjectIndex >= 0 ? (projectAgentQueries[activeProjectIndex]?.data?.agents.length ?? 0) : 0
  const platformAgentsCount = platformAgentsQuery.data?.agents.length ?? 0

  useEffect(() => {
    if (!activeTargetKey) {
      scrolledTargetRef.current = null
      return
    }
    if (scrolledTargetRef.current === activeTargetKey) return
    if (activeRowRef.current) {
      activeRowRef.current.scrollIntoView?.({ block: 'nearest' })
      scrolledTargetRef.current = activeTargetKey
    }
  }, [activeTargetKey, persistedExpanded, activeProjectAgentsCount, platformAgentsCount])

  // Global Inbox pending counts & in-progress task counts across all projects.
  const pending = useInboxPending().data
  const overviewCounts = pending && { questions: pending.questions.length, unread: pending.unread.length }
  const allTaskPending = pending && sumPending(pending.byTask)
  const pendingByAgent = useMemo(() => new Map((pending?.byAgent ?? []).map((row) => [row.agentId, row])), [pending])
  // Agents whose approval question waits for the person (their conversation's request, not a task step's).
  const approvals = useMemo(
    () =>
      new Set(
        (pending?.questions ?? []).flatMap((item) =>
          item.message.question?.kind === 'permission' && item.message.task === null && item.message.from.kind === 'agent' && item.message.from.id
            ? [item.message.from.id]
            : [],
        ),
      ),
    [pending],
  )
  const pendingByProject = useMemo(() => {
    const map = new Map<string, PendingCounts>()
    if (!pending) return map
    for (const item of pending.questions) {
      if (!item.projectId) continue
      const current = map.get(item.projectId) ?? { questions: 0, unread: 0 }
      map.set(item.projectId, { questions: current.questions + 1, unread: current.unread })
    }
    for (const item of pending.unread) {
      if (!item.projectId) continue
      const current = map.get(item.projectId) ?? { questions: 0, unread: 0 }
      map.set(item.projectId, { questions: current.questions, unread: current.unread + 1 })
    }
    return map
  }, [pending])

  const projectIds = useMemo(() => projectList.map((p) => p.id), [projectList])
  const allTaskCounts = useAllProjectTaskCounts(projectIds)

  const platformAgents = useMemo(() => platformAgentsQuery.data?.agents ?? [], [platformAgentsQuery.data?.agents])
  const shownPlatformAgents = useMemo(
    () => (searching ? platformAgents.filter((agent) => matchesAgent(agent, search)) : platformAgents),
    [platformAgents, search, searching],
  )

  // Compute filtered project rows; during search, visually expand collapsed projects with matching Agents without mutating saved state.
  const visibleProjects = useMemo(() => {
    return projectList
      .map((project, index) => {
        const query = projectAgentQueries[index]
        const list = query?.data?.agents ?? []
        const isPersistedExpanded = persistedExpanded.has(project.id)
        if (!searching) {
          return {
            project,
            expanded: isPersistedExpanded,
            agents: list,
            loading: isPersistedExpanded && (query?.isPending ?? false),
            error: query?.isError ? query.error : null,
          }
        }
        const projectMatches = project.name.toLowerCase().includes(keyword)
        const matchingAgents = list.filter((agent) => matchesAgent(agent, search))
        if (!projectMatches && matchingAgents.length === 0) return null
        const expanded = matchingAgents.length > 0 ? true : isPersistedExpanded
        return {
          project,
          expanded,
          agents: matchingAgents.length > 0 ? matchingAgents : list,
          loading: query?.isPending ?? false,
          error: query?.isError ? query.error : null,
        }
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
  }, [projectList, projectAgentQueries, persistedExpanded, searching, keyword, search])

  // The phone drawer's search also finds tasks (by title, number or branch, in every project), as the task list's search does.
  const [taskQuery, setTaskQuery] = useState('')
  useEffect(() => {
    // Ask once typing pauses, not on every key.
    const timer = window.setTimeout(() => setTaskQuery(phone ? search.trim() : ''), 250)
    return () => window.clearTimeout(timer)
  }, [phone, search])
  const taskSearch = useTaskList({ q: taskQuery, sort: 'updated', order: 'desc', page: 1, pageSize: 6 }, phone && taskQuery !== '')
  const foundTasks = phone && searching && taskQuery !== '' ? (taskSearch.data?.tasks ?? []) : []
  const projectNames = useMemo(() => new Map(projectList.map((project) => [project.id, project.name])), [projectList])

  const anySearchLoading =
    searching &&
    (projectAgentQueries.some((q) => q.isPending) || platformAgentsQuery.isPending || (phone && (taskQuery !== search.trim() || taskSearch.isFetching)))
  const noSearchMatches =
    searching && !anySearchLoading && visibleProjects.length === 0 && shownPlatformAgents.length === 0 && foundTasks.length === 0

  // Reordering: a drag on a computer, or Move up / Move down in a row's ⋯ menu; neither while searching (the tree then shows only some
  // rows). The list changes at once and goes back, with a short message, when saving fails.
  const treeRef = useRef<HTMLDivElement | null>(null)
  const reorderProjects = useReorderProjects()
  const reorderAgents = useReorderAgents()
  const reorderFailed = (error: ApiError) => toastStore.show(error.status === 412 ? text.tree.reorderStale : text.tree.reorderFailed)
  const listAgents = (scope: ScopeKey) =>
    scope === PLATFORM ? platformAgents : (projectAgentQueries[projectList.findIndex((p) => p.id === scope)]?.data?.agents ?? [])
  const move = (list: string, from: number, to: number) => {
    const ids = list === PROJECTS ? projectList.map((p) => p.id) : listAgents(list.slice(AGENTS.length)).map((agent) => agent.id)
    if (from === to || from < 0 || to < 0 || from >= ids.length || to >= ids.length) return
    const next = moveItem(ids, from, to)
    if (list === PROJECTS) reorderProjects.mutate(next, { onError: reorderFailed })
    else reorderAgents.mutate({ scope: list.slice(AGENTS.length), agentIds: next }, { onError: reorderFailed })
  }
  const { drag, start } = useSidebarDrag(treeRef, move)
  const reorder: SidebarReorder = { drag, canDrag: !phone && !searching && reachable, canMove: !searching && reachable, start, move }
  const platformList = agentList(PLATFORM)

  const offline = (!reachable && !projects) || (!projects && isUnreachable(projectsError))
  const desktop = hasInsetTitleBar()
  const paletteShortcut = text.paletteShortcut(mac)

  const brandLink = (
    <Link to="/" onClick={onClose} className="truncate rounded-sm outline-none focus-visible:shadow-focus">
      <BrandWordmark />
    </Link>
  )

  const collapseButton = onCollapse && (
    <button
      type="button"
      aria-label={text.collapseNav}
      title={`${text.collapseNav} (${text.sidebarShortcut(mac)})`}
      onClick={onCollapse}
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-ticket text-sidebar-muted transition-colors outline-none hover:bg-sidebar-hover hover:text-sidebar-fg focus-visible:shadow-focus"
    >
      <PanelLeftClose className="size-4" strokeWidth={1.8} />
    </button>
  )

  const closeButton = onClose && (
    <button
      type="button"
      aria-label={text.closeMenu}
      onClick={onClose}
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-ticket border border-sidebar-border bg-sidebar-control-bg text-sidebar-control-fg outline-none hover:bg-sidebar-hover focus-visible:shadow-focus"
    >
      <NavIcon name="close" className="size-3.5 [stroke-width:2.6]" />
    </button>
  )

  return (
    <nav
      aria-label={text.nav}
      className="flex h-full w-full flex-col border-r border-sidebar-border bg-sidebar-bg text-sidebar-fg"
    >
      {phone ? (
        <div className="flex shrink-0 flex-col gap-2.5 px-3 pt-[max(12px,env(safe-area-inset-top))] pb-2">
          <PhoneComputerCard onNavigate={onClose} />
          <div className="flex h-10 items-center gap-2 rounded-full border border-sidebar-border bg-sidebar-control-bg px-3.5 text-sidebar-control-fg transition-colors focus-within:border-hairline-strong">
            <NavIcon name="search" className="size-4 shrink-0 text-sidebar-muted" />
            <input
              ref={searchRef}
              type="search"
              aria-label={text.phone.search}
              placeholder={text.phone.search}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="min-w-0 flex-1 bg-transparent text-base text-sidebar-control-fg outline-none placeholder:text-sidebar-muted"
            />
          </div>
        </div>
      ) : (
        <>
      {/* Top 48px bar: on macOS inset title bar, place the collapse/close toggle + brand immediately to the right of the traffic lights. */}
      <div
        className={cn(
          'flex h-12 shrink-0 items-center gap-2',
          desktop ? 'window-drag pr-3 pl-[84px]' : 'justify-between px-3.5',
        )}
      >
        {desktop ? (
          <>
            {collapseButton}
            {closeButton}
            {brandLink}
          </>
        ) : (
          <>
            {brandLink}
            {collapseButton}
            {closeButton}
          </>
        )}
      </div>

      {/* Inline search across projects and Agents with command-palette shortcut */}
      <div className="shrink-0 px-3 pb-2.5">
        <div className="flex h-[34px] items-center gap-2 rounded-ticket border border-sidebar-border bg-sidebar-control-bg px-2.5 text-sidebar-control-fg transition-colors focus-within:border-hairline-strong">
          <NavIcon name="search" className="size-3.5 shrink-0 text-sidebar-muted" />
          <input
            ref={searchRef}
            type="search"
            aria-label={text.search.global}
            placeholder={text.search.placeholder}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="min-w-0 flex-1 bg-transparent text-[14px] text-sidebar-control-fg outline-none placeholder:text-sidebar-muted"
          />
          {onOpenPalette ? (
            <button
              type="button"
              aria-label={text.palette.open}
              title={`${text.palette.title} (${paletteShortcut})`}
              onClick={onOpenPalette}
              className="shrink-0 cursor-pointer rounded-stamp border border-sidebar-border bg-sidebar-hover px-[5px] font-sans text-[11.5px] leading-4 text-sidebar-muted transition-colors outline-none hover:text-sidebar-fg focus-visible:shadow-focus"
            >
              <kbd className="font-sans">{paletteShortcut}</kbd>
            </button>
          ) : (
            <kbd
              aria-hidden="true"
              className="shrink-0 rounded-stamp border border-sidebar-border bg-sidebar-hover px-[5px] font-sans text-[11.5px] leading-4 text-sidebar-muted"
            >
              {paletteShortcut}
            </kbd>
          )}
        </div>
      </div>

        </>
      )}

      {/* Fixed Overview and Tasks: the tree scrolls below them; a hairline under them shows only while the tree is scrolled.
          Positioned so sr-only descriptions inside badges stay inside this block. In the phone drawer they sit at the bottom. */}
      {!phone && (
      <div data-sidebar-pinned data-scrolled={treeScrolled ? 'true' : undefined} className="relative flex shrink-0 flex-col gap-0.5 px-3 pt-0.5 pb-0.5">
        <NavItem
          to="/"
          icon="overview"
          label={text.items.overview}
          current={here.overview}
          onClick={onClose}
          badge={<PendingBadge sticker counts={overviewCounts} />}
        />
        <NavItem
          to="/tasks"
          icon="tasks"
          label={text.items.tasks}
          current={here.allTasks}
          onClick={onClose}
          badge={
            <span className="flex shrink-0 items-center gap-1.5 empty:hidden">
              <ActiveTaskBadge counts={allTaskCounts.soFar} />
              <PendingBadge sticker counts={allTaskPending} />
            </span>
          }
        />
        {/* Only when this console may use the terminal (the switch on, and at the remote door a device allowed to). */}
        {terminalAccess.data?.allowed && (
          <NavItem to="/terminal" icon="terminal" label={text.items.terminal} current={here.terminal} onClick={onClose} />
        )}
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-x-0 bottom-0 h-px bg-sidebar-border transition-opacity duration-150',
            treeScrolled ? 'opacity-100' : 'opacity-0',
          )}
        />
      </div>
      )}

      {/* Scrollable tree: positioned so sr-only descriptions inside badges scroll with the list instead of stretching the page. */}
      <div
        ref={treeRef}
        data-sidebar-scroll
        onScroll={(event) => setTreeScrolled(event.currentTarget.scrollTop > 0)}
        className="relative flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto px-3 pb-3 [scrollbar-color:var(--hairline-strong)_transparent] [scrollbar-width:thin]"
      >
        {offline ? (
          <div className="mt-2">
            <SidebarSkeleton />
          </div>
        ) : (
          <>
            {noSearchMatches && (
              <p role="status" className="mt-3 px-2.5 text-[13.5px] text-sidebar-muted">
                {phone ? text.phone.noMatch : text.search.noMatch}
              </p>
            )}

            {/* Projects tree */}
            {(!searching || visibleProjects.length > 0) && (
              <section aria-labelledby={projectsHeadingId} className="flex flex-col gap-0.5">
                <div className={navGroupClass}>
                  <h2 id={projectsHeadingId} title={text.groups.projects} className="min-w-0 truncate font-semibold">
                    {text.groups.projects}
                  </h2>
                  <button
                    type="button"
                    aria-label={text.tree.newProject}
                    title={text.tree.newProject}
                    disabled={!reachable}
                    onClick={() => setCreatingProject(true)}
                    className={navAddClass}
                  >
                    <NavIcon name="plus" className="size-3 [stroke-width:3]" />
                  </button>
                </div>

                {!projects && !projectsError && <p className="px-2.5 text-[13.5px] text-sidebar-muted">{t.common.loading}</p>}
                {!projects && projectsError ? <ErrorAlert error={projectsError} className="text-[13px]" /> : null}
                {projects && projects.length === 0 && !searching && (
                  <p className="px-2.5 text-[13.5px] text-sidebar-muted">{text.noProjects}</p>
                )}

                {visibleProjects.length > 0 && (
                  <ul aria-labelledby={projectsHeadingId} className="relative flex flex-col gap-0.5">
                    {visibleProjects.map((entry, index) => {
                      const isCurrentProject = here.projectName === entry.project.name && here.projectAgentId === null
                      return (
                        <ProjectTreeNode
                          key={entry.project.id}
                          project={entry.project}
                          index={index}
                          count={visibleProjects.length}
                          reorder={reorder}
                          expanded={entry.expanded}
                          isCurrentProject={isCurrentProject}
                          currentAgentId={here.projectName === entry.project.name ? here.projectAgentId : null}
                          agents={entry.agents}
                          agentsLoading={entry.loading}
                          agentsError={entry.error}
                          searching={searching}
                          projectPending={pendingByProject.get(entry.project.id)}
                          pendingByAgent={pendingByAgent}
                          approvals={approvals}
                          phone={phone}
                          reachable={reachable}
                          activeRowRef={activeRowRef}
                          onToggle={toggleProject}
                          onCreateAgent={(proj) => setCreatingAgent({ kind: 'project', project: proj })}
                          onClose={onClose}
                        />
                      )
                    })}
                    <DropLine drag={drag} list={PROJECTS} />
                  </ul>
                )}
              </section>
            )}

            {/* Platform Agents group (separate from projects) */}
            {(!searching || shownPlatformAgents.length > 0) && (
              <section aria-labelledby={platformHeadingId} className="flex flex-col gap-0.5">
                <div className={navGroupClass}>
                  <h2 id={platformHeadingId} title={text.groups.platformAgents} className="min-w-0 truncate font-semibold">
                    {text.groups.platformAgents}
                  </h2>
                  <button
                    type="button"
                    aria-label={text.tree.newPlatformAgent}
                    title={text.tree.newPlatformAgent}
                    disabled={!reachable}
                    onClick={() => setCreatingAgent({ kind: 'platform' })}
                    className={navAddClass}
                  >
                    <NavIcon name="plus" className="size-3 [stroke-width:3]" />
                  </button>
                </div>

                {platformAgentsQuery.isPending && <p className="px-2.5 text-[13px] text-sidebar-muted">{t.common.loading}</p>}
                {platformAgentsQuery.isError && <ErrorAlert error={platformAgentsQuery.error} className="text-[13px]" />}
                {platformAgentsQuery.isSuccess && platformAgents.length === 0 && !searching && (
                  <p className="px-2.5 text-[13px] text-sidebar-muted">{t.agents.empty}</p>
                )}
                {shownPlatformAgents.length > 0 && (
                  <ul aria-labelledby={platformHeadingId} className="relative flex flex-col gap-0.5">
                    {shownPlatformAgents.map((agent, index) => {
                      const current = agent.id === here.platformAgentId
                      return (
                        <AgentRow
                          key={agent.id}
                          agent={agent}
                          scope={{ kind: 'platform' }}
                          current={current}
                          pending={pendingByAgent.get(agent.id)}
                          approval={phone && approvals.has(agent.id)}
                          tall={phone}
                          onSelect={onClose}
                          rowRef={current ? activeRowRef : undefined}
                          dragging={drag?.list === platformList && drag.from === index}
                          handle={dragHandleProps(reorder.canDrag, (event) => start(event, platformList, index))}
                          menu={<MoveItems reorder={reorder} list={platformList} index={index} count={shownPlatformAgents.length} />}
                        />
                      )
                    })}
                    <DropLine drag={drag} list={platformList} />
                  </ul>
                )}
              </section>
            )}

            {foundTasks.length > 0 && (
              <section aria-label={text.items.tasks} data-drawer-tasks className="flex flex-col gap-0.5">
                <div className={navGroupClass}>
                  <h2 className="min-w-0 truncate font-semibold">{text.items.tasks}</h2>
                </div>
                <ul className="flex flex-col gap-0.5">
                  {foundTasks.map((task) => {
                    const projectName = projectNames.get(task.projectId)
                    if (!projectName) return null
                    return (
                      <li key={task.id} className="min-w-0">
                        <Link
                          to={`${tasksPath(projectName)}/${task.id}`}
                          onClick={onClose}
                          className="flex min-h-11 min-w-0 flex-col justify-center gap-0.5 rounded-ticket px-2 py-1.5 text-sidebar-fg outline-none hover:bg-sidebar-hover focus-visible:shadow-focus"
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="shrink-0 font-mono text-[12px] font-semibold text-sidebar-muted tabular-nums">{t.tasks.numberLabel(task.number)}</span>
                            <span className="min-w-0 flex-1 truncate text-[15px] font-medium">{task.title || task.id}</span>
                          </span>
                          <span className="flex min-w-0 items-center gap-2 pl-0.5 text-[12px] text-sidebar-muted">
                            <TaskBadge status={task.status} />
                            <span className="min-w-0 truncate">{projectName}</span>
                          </span>
                        </Link>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )}
          </>
        )}
      </div>

      {/* Fixed bottom dock: degraded/unreachable connection pill + downloaded-update notice + UserMenu; in the phone drawer the
          three big tiles instead (the account, appearance and platform pages are in the phone's Settings list). */}
      <div
        className={cn(
          'flex min-w-0 shrink-0 flex-col gap-1.5 border-t border-sidebar-border px-2.5',
          phone ? 'pt-2 pb-[max(10px,env(safe-area-inset-bottom))]' : 'py-2',
        )}
      >
        <ConnectionStatus compact className="w-full" />
        <UpdateNotice />
        {phone ? (
          <div className="grid grid-cols-3 gap-1.5">
            <PhoneTile
              to="/tasks"
              icon={<ListChecksIcon aria-hidden="true" className="size-5" strokeWidth={2.1} />}
              label={text.phone.tiles.tasks}
              current={here.allTasks}
              onClick={onClose}
              badge={
                <span className="flex items-center gap-1 empty:hidden">
                  <ActiveTaskBadge counts={allTaskCounts.soFar} />
                  <PendingBadge sticker counts={allTaskPending} />
                </span>
              }
            />
            <PhoneTile
              to="/"
              icon={<LayoutGridIcon aria-hidden="true" className="size-5" strokeWidth={2.1} />}
              label={text.phone.tiles.overview}
              current={here.overview}
              onClick={onClose}
              badge={<PendingBadge sticker counts={overviewCounts} />}
            />
            <PhoneTile
              to="/settings"
              icon={<SettingsIcon aria-hidden="true" className="size-5" strokeWidth={2.1} />}
              label={text.phone.tiles.settings}
              current={pathname === '/settings' || pathname.startsWith('/settings/')}
              onClick={onClose}
            />
          </div>
        ) : (
          <UserMenu onNavigate={onClose} />
        )}
      </div>

      {creatingProject && <CreateProjectDialog onClose={() => setCreatingProject(false)} />}
      {creatingAgent && <CreateAgentDialog scope={creatingAgent} onClose={() => setCreatingAgent(null)} />}
    </nav>
  )
}
