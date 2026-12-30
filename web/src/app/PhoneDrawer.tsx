import { isOpenApproval } from '@/features/permissions/request-preview'
import { useEffect, useId, useMemo, useState, type ReactNode, type Ref } from 'react'
import { Link, useNavigate } from 'react-router'
import { DropdownMenu } from 'radix-ui'
import { ChevronRight, Folder, FolderOpen, LayoutGridIcon, ListChecksIcon, MoreHorizontal, SettingsIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { pendingTotal, useInboxPending, type PendingCounts } from '@/api/console-inbox'
import { useTerminalAccess } from '@/api/terminal'
import { tasksPath, useAllProjectTaskCounts, useTaskList } from '@/api/tasks'
import { ErrorAlert } from '@/components/ErrorAlert'
import { NavIcon } from '@/components/NavIcon'
import { matchesAgent } from '@/features/agents/agent-filter'
import { PhoneAgentRow, SidebarSkeleton } from '@/features/agents/AgentList'
import { CreateAgentDialog } from '@/features/agents/CreateAgentDialog'
import { PendingBadge } from '@/features/console-inbox/PendingBadge'
import { UpdateNotice } from '@/features/desktop/UpdateNotice'
import { PhoneDrawingRows } from '@/features/drawings/lazy'
import { CreateProjectDialog } from '@/features/projects/CreateProjectDialog'
import { PhoneComputerCard } from '@/features/phone/PhoneComputerCard'
import { ActiveTaskBadge } from '@/features/tasks/ActiveTaskBadge'
import { TaskBadge } from '@/features/tasks/TaskBadge'
import { t } from '@/i18n'
import { isUnreachable } from '@/lib/errors'
import { navAddClass, navGroupClass, navMenuContentClass, navMenuItemClass } from '@/lib/nav-row'
import { PLATFORM, projectBase, type Scope } from '@/lib/scope'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import { ConnectionStatus } from './ConnectionStatus'
import { PlatformMarks } from './left-side/PlatformSection'
import { askingTasks, unreadNotes } from './left-side/row-state'
import { PhoneTaskRows } from './left-side/TaskRows'
import { MoveItems } from './left-side/TreeParts'
import { agentList, PROJECTS, useLeftTree, type SidebarReorder } from './left-side/use-left-tree'
import { platformWaits, usePlatformFold } from './left-side/use-platform-fold'

const text = t.shell

const sumPending = (rows: readonly PendingCounts[]): PendingCounts => ({
  questions: rows.reduce((total, row) => total + row.questions, 0),
  unread: rows.reduce((total, row) => total + row.unread, 0),
})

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
  reachable,
  activeRowRef,
  onToggle,
  onCreateAgent,
  onClose,
  children,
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
  // Agents with an approval waiting .
  approvals: ReadonlySet<string>
  reachable: boolean
  activeRowRef: Ref<HTMLAnchorElement>
  onToggle: (projectId: string) => void
  onCreateAgent: (project: Schemas['Project']) => void
  onClose?: () => void
  // What stands above its Agents: its tasks under way and its drawings.
  children: ReactNode
}) {
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = useState(false)
  const agentsPanelId = useId()
  const scope: Scope = { kind: 'project', project }
  const hasPending = pendingTotal(projectPending) > 0
  const agentsListKey = agentList(project.id)

  const go = (to: string) => {
    onClose?.()
    void navigate(to)
  }

  return (
    <li className="min-w-0">
      <div
        className={cn(
          'relative flex h-11 min-w-0 items-center gap-1 rounded-ticket border border-transparent pr-1.5 pl-1 transition-colors',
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
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm py-1 text-[15px] leading-none outline-none focus-visible:shadow-focus"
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

        {hasPending && (
          <span className="flex shrink-0 items-center">
            <PendingBadge sticker counts={projectPending} />
          </span>
        )}

        {/* The project's actions are always shown: there is no hover. */}
        <div className="flex shrink-0 items-center gap-0.5 rounded-ticket pl-1">
          <button
            type="button"
            aria-label={text.tree.newAgentIn(project.name)}
            title={text.tree.newAgentIn(project.name)}
            disabled={!reachable}
            onClick={() => onCreateAgent(project)}
            className="inline-flex size-9 cursor-pointer items-center justify-center rounded-sm text-sidebar-muted transition-colors outline-none hover:bg-sidebar-control-bg/80 hover:text-sidebar-fg focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-40"
          >
            <NavIcon name="plus" className="size-3.5 [stroke-width:2.4]" />
          </button>

          <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                aria-label={text.tree.projectActions(project.name)}
                title={text.tree.projectActions(project.name)}
                className="inline-flex size-9 cursor-pointer items-center justify-center rounded-sm text-sidebar-muted transition-colors outline-none hover:bg-sidebar-control-bg/80 hover:text-sidebar-fg focus-visible:shadow-focus"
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
          {children}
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
                  <PhoneAgentRow
                    key={agent.id}
                    agent={agent}
                    scope={scope}
                    current={current}
                    pending={pendingByAgent.get(agent.id)}
                    approval={approvals.has(agent.id)}
                    onSelect={onClose}
                    rowRef={current ? activeRowRef : undefined}
                    menu={<MoveItems reorder={reorder} list={agentsListKey} index={agentIndex} count={agents.length} />}
                  />
                )
              })}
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

// The phone's left drawer: the computer and search on top, the project tree with taller rows, and Tasks / Overview / Settings at the
// bottom under the thumb.
export function PhoneDrawer({
  projects,
  projectsError,
  windowButtons,
  onClose,
}: {
  projects: Schemas['Project'][] | undefined
  projectsError?: unknown
  // The desktop app's window is this narrow, and its own three buttons stand in its top left corner (macOS): the drawer begins below them.
  windowButtons: boolean
  onClose: () => void
}) {
  const [search, setSearch] = useState('')
  const [creatingAgent, setCreatingAgent] = useState<Scope | null>(null)
  const [creatingProject, setCreatingProject] = useState(false)
  const projectsHeadingId = useId()
  const platformHeadingId = useId()
  const platformPanelId = useId()
  const keyword = search.trim().toLowerCase()
  const searching = keyword.length > 0
  const {
    pathname, here, reachable, projectList, expanded: persistedExpanded, toggleProject,
    tasks, tasksOf, hasTaskRow, openTasks, showTasks,
    drawingsOf, openDrawings, showDrawings,
    projectAgents: projectAgentQueries, platform: platformAgentsQuery, platformAgents, nameOf,
    activeRowRef, treeRef, reorder,
  } = useLeftTree(projects, { searching, draggable: false })
  const now = useNow(30_000)

  // Global Inbox pending counts & in-progress task counts across all projects.
  const pending = useInboxPending().data
  // Known before an Agent's menu opens, so that its items do not move under the finger.
  useTerminalAccess()
  const overviewCounts = pending && { questions: pending.questions.length, unread: pending.unread.length }
  const allTaskPending = pending && sumPending(pending.byTask)
  const unread = useMemo(() => unreadNotes(pending?.unread ?? []), [pending])
  const asking = useMemo(() => askingTasks(pending?.questions ?? []), [pending])
  const pendingByAgent = useMemo(() => new Map((pending?.byAgent ?? []).map((row) => [row.agentId, row])), [pending])
  // Agents whose approval question waits for the person (their conversation's request, not a task step's).
  const approvals = useMemo(
    () =>
      new Set(
        (pending?.questions ?? []).flatMap((item) =>
          isOpenApproval(item.message) && item.message.task === null && item.message.from.kind === 'agent' && item.message.from.id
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

  const shownPlatformAgents = useMemo(
    () => (searching ? platformAgents.filter((agent) => matchesAgent(agent, search)) : platformAgents),
    [platformAgents, search, searching],
  )

  // The tasks stand above the Agents. When the drawer opens for the first time the Agents wait for them, so that no Agent moves away from under
  // the finger; when the tasks cannot be had, the Agents come without them.
  const tasksFirst = !searching && tasks.isLoading && tasks.failureCount === 0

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
            agents: tasksFirst ? [] : list,
            loading: isPersistedExpanded && (tasksFirst || (query?.isPending ?? false)),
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
  }, [projectList, projectAgentQueries, persistedExpanded, searching, tasksFirst, keyword, search])

  // The phone drawer's search also finds tasks (by title, number or branch, in every project), as the task list's search does.
  const [taskQuery, setTaskQuery] = useState('')
  useEffect(() => {
    // Ask once typing pauses, not on every key.
    const timer = window.setTimeout(() => setTaskQuery(search.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [search])
  const taskSearch = useTaskList({ q: taskQuery, sort: 'updated', order: 'desc', page: 1, pageSize: 6 }, taskQuery !== '')
  const foundTasks = searching && taskQuery !== '' ? (taskSearch.data?.tasks ?? []) : []
  const projectNames = useMemo(() => new Map(projectList.map((project) => [project.id, project.name])), [projectList])

  const anySearchLoading =
    searching &&
    (projectAgentQueries.some((q) => q.isPending) || platformAgentsQuery.isPending || taskQuery !== search.trim() || taskSearch.isFetching)
  const noSearchMatches =
    searching && !anySearchLoading && visibleProjects.length === 0 && shownPlatformAgents.length === 0 && foundTasks.length === 0

  const platformList = agentList(PLATFORM)
  const { folded: platformFolded, toggle: togglePlatform } = usePlatformFold()
  const platformOpen = searching || !platformFolded

  const offline = (!reachable && !projects) || (!projects && isUnreachable(projectsError))

  return (
    <nav
      aria-label={text.nav}
      className="flex h-full w-full flex-col border-r border-sidebar-border bg-sidebar-bg text-sidebar-fg"
    >
        <div className={cn('flex shrink-0 flex-col gap-2.5 px-3 pt-[max(12px,env(safe-area-inset-top))] pb-2', windowButtons && 'window-drag pt-[52px]')}>
          <PhoneComputerCard onNavigate={onClose} />
          <div className="flex h-10 items-center gap-2 rounded-full border border-sidebar-border bg-sidebar-control-bg px-3.5 text-sidebar-control-fg transition-colors focus-within:border-hairline-strong">
            <NavIcon name="search" className="size-4 shrink-0 text-sidebar-muted" />
            <input
              type="search"
              aria-label={text.phone.search}
              placeholder={text.phone.search}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="min-w-0 flex-1 bg-transparent text-base text-sidebar-control-fg outline-none placeholder:text-sidebar-muted"
            />
          </div>
        </div>

      {/* Scrollable tree: positioned so sr-only descriptions inside badges scroll with the list instead of stretching the page. */}
      <div
        ref={treeRef}
        data-sidebar-scroll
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
                {text.phone.noMatch}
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
                      const { project } = entry
                      const mine = here.projectName === project.name
                      const tasksOpen = openTasks.includes(project.id)
                      const taskShown = entry.expanded && !searching && tasksOpen && hasTaskRow(project.id)
                      return (
                        <ProjectTreeNode
                          key={project.id}
                          project={project}
                          index={index}
                          count={visibleProjects.length}
                          reorder={reorder}
                          expanded={entry.expanded}
                          isCurrentProject={mine && here.projectAgentId === null && !taskShown}
                          currentAgentId={mine ? here.projectAgentId : null}
                          agents={entry.agents}
                          agentsLoading={entry.loading}
                          agentsError={entry.error}
                          searching={searching}
                          projectPending={pendingByProject.get(project.id)}
                          pendingByAgent={pendingByAgent}
                          approvals={approvals}
                          reachable={reachable}
                          activeRowRef={activeRowRef}
                          onToggle={toggleProject}
                          onCreateAgent={(proj) => setCreatingAgent({ kind: 'project', project: proj })}
                          onClose={onClose}
                        >
                          {!searching && !tasksFirst && (
                            <>
                              <PhoneTaskRows
                                project={project}
                                tasks={tasksOf(project.id)}
                                open={tasksOpen}
                                onOpenChange={showTasks}
                                nameOf={nameOf}
                                asking={asking}
                                unread={unread.tasks}
                                now={now}
                                currentTaskId={mine ? here.taskId : null}
                                rowRef={activeRowRef}
                                onSelect={onClose}
                              />
                              <PhoneDrawingRows
                                project={project}
                                drawings={drawingsOf(project.id)}
                                open={openDrawings.includes(project.id)}
                                onOpenChange={showDrawings}
                                onSelect={onClose}
                              />
                            </>
                          )}
                        </ProjectTreeNode>
                      )
                    })}
                  </ul>
                )}
              </section>
            )}

            {/* Platform Agents group (separate from projects) */}
            {(!searching || shownPlatformAgents.length > 0) && (
              <section aria-labelledby={platformHeadingId} className="flex flex-col gap-0.5">
                {/* The whole heading folds and unfolds the group; a search shows its hits, folded or not. */}
                <div className={cn(navGroupClass, 'relative mt-0 h-11 gap-1 rounded-ticket pl-[5px]', !searching && 'hover:bg-sidebar-hover')}>
                  <button
                    type="button"
                    aria-expanded={platformOpen}
                    aria-controls={platformOpen ? platformPanelId : undefined}
                    aria-label={platformOpen ? text.tree.collapsePlatform : text.tree.expandPlatform}
                    disabled={searching}
                    onClick={togglePlatform}
                    className="absolute inset-0 cursor-pointer rounded-ticket outline-none focus-visible:shadow-focus disabled:cursor-default"
                  />
                  {/* Turned, the arrow is painted over the button: a tap on it goes through to the button. */}
                  <span aria-hidden="true" data-platform-arrow className="pointer-events-none inline-flex size-5 shrink-0 items-center justify-center">
                    <ChevronRight className={cn('size-3.5 transition-transform duration-150', platformOpen && 'rotate-90')} strokeWidth={2} />
                  </span>
                  <h2 id={platformHeadingId} className="min-w-0 truncate font-semibold">
                    {text.groups.platformAgents}
                  </h2>
                  <span className="ml-auto flex shrink-0 items-center gap-2">
                    {!platformOpen && <PlatformMarks count={platformAgents.length} waits={platformWaits(pending?.questions)} />}
                    <button
                      type="button"
                      aria-label={text.tree.newPlatformAgent}
                      title={text.tree.newPlatformAgent}
                      disabled={!reachable}
                      onClick={() => setCreatingAgent({ kind: 'platform' })}
                      className={cn(navAddClass, 'relative -mr-1.5 size-9')}
                    >
                      <NavIcon name="plus" className="size-3 [stroke-width:3]" />
                    </button>
                  </span>
                </div>

                {platformOpen && (
                  <div id={platformPanelId} className="flex flex-col gap-0.5">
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
                            <PhoneAgentRow
                              key={agent.id}
                              agent={agent}
                              scope={{ kind: 'platform' }}
                              current={current}
                              pending={pendingByAgent.get(agent.id)}
                              approval={approvals.has(agent.id)}
                              onSelect={onClose}
                              rowRef={current ? activeRowRef : undefined}
                              menu={<MoveItems reorder={reorder} list={platformList} index={index} count={shownPlatformAgents.length} />}
                            />
                          )
                        })}
                      </ul>
                    )}
                  </div>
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

      {/* Fixed bottom dock: degraded/unreachable connection pill + downloaded-update notice + the three big tiles (the account,
          appearance and platform pages are in the phone's Settings list). */}
      <div className="flex min-w-0 shrink-0 flex-col gap-1.5 border-t border-sidebar-border px-2.5 pt-2 pb-[max(10px,env(safe-area-inset-bottom))]">
        <ConnectionStatus compact className="w-full" />
        <UpdateNotice />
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
      </div>

      {creatingProject && <CreateProjectDialog onClose={() => setCreatingProject(false)} />}
      {creatingAgent && <CreateAgentDialog scope={creatingAgent} onClose={() => setCreatingAgent(null)} />}
    </nav>
  )
}
