import { useId, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { LayersIcon, SearchIcon, XIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { useDrawings } from '@/api/drawings'
import { useInboxPending } from '@/api/console-inbox'
import { BrandWordmark } from '@/components/BrandWordmark'
import { ErrorAlert } from '@/components/ErrorAlert'
import { NavIcon } from '@/components/NavIcon'
import { SidebarSkeleton } from '@/features/agents/AgentList'
import { CreateAgentDialog } from '@/features/agents/CreateAgentDialog'
import { mac } from '@/features/chat/composer-style'
import { hasInsetTitleBar } from '@/features/desktop/desktop'
import { UpdateNotice } from '@/features/desktop/UpdateNotice'
import { useDrawingActions } from '@/features/drawings/actions'
import { DrawingRows } from '@/features/drawings/lazy'
import { CreateProjectDialog } from '@/features/projects/CreateProjectDialog'
import { t } from '@/i18n'
import { isUnreachable } from '@/lib/errors'
import { PLATFORM, type Scope } from '@/lib/scope'
import { finePointerQuery, useMediaQuery } from '@/lib/use-media-query'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import { ConnectionStatus } from './ConnectionStatus'
import { NewMenu } from './left-side/NewMenu'
import { AgentRows, headingButtonClass, ProjectSection } from './left-side/ProjectSection'
import { unreadNotes } from './left-side/row-state'
import { TaskRows, TASKS_SHOWN } from './left-side/TaskRows'
import { DropLine } from './left-side/TreeParts'
import { useActiveTasks } from './left-side/use-active-tasks'
import { PROJECTS, useLeftTree } from './left-side/use-left-tree'
import { headingClass } from './left-side/side-row'
import { useSteadyScroll } from './left-side/steady-scroll'
import { besideSideButton, sideButtonLeft } from './side-button'
import type { WaitingThing } from './left-side/waiting'
import { WaitingBlock } from './left-side/WaitingBlock'
import { UserMenu } from './UserMenu'

const text = t.shell
const iconButton =
  'inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-sidebar-group outline-none hover:bg-sidebar-hover hover:text-sidebar-fg focus-visible:shadow-focus'

// The left side of the console on a computer (and in the drawer of a narrow window): the desk the page lies on.
// - Top (fixed): the brand, New and search. The button that folds this side stands over it, left of the brand (AppLayout).
// - What waits for the person (fixed, only while something does): a sheet of its own above the list.
// - Middle (the part that scrolls): each project with its tasks under way, its Agents and its drawings, then the platform's Agents.
// - Bottom (fixed): the connection while it is not well, the desktop app's update, and the account with the pages that belong to no project.
export function Sidebar({
  projects,
  projectsError,
  windowButtons,
  waiting,
  openWaitingId,
  onOpenWaiting,
  newOpen,
  onNewOpenChange,
  onClose,
  onOpenPalette,
}: {
  projects: Schemas['Project'][] | undefined
  projectsError?: unknown
  // The window's own three buttons stand in its top left corner (macOS).
  windowButtons: boolean
  waiting: WaitingThing[]
  // The thing whose card is open.
  openWaitingId: string | null
  onOpenWaiting: (id: string) => void
  newOpen: boolean
  onNewOpenChange: (open: boolean) => void
  // In the drawer of a narrow window: closes it.
  onClose?: () => void
  onOpenPalette: () => void
}) {
  const [creatingAgent, setCreatingAgent] = useState<Scope | null>(null)
  const [creatingProject, setCreatingProject] = useState(false)
  const platformHeadingId = useId()
  const now = useNow(30_000)
  const { data: tasks, isPending: tasksPending } = useActiveTasks()
  const { activeRowRef, treeRef, ...tree } = useLeftTree(projects, { loading: tasksPending })
  const { here, reachable, projectList, reorder } = tree
  // Where a mouse can drag the rows, the menus do not say it again. The drawer of a narrow window keeps the entries, as a phone's does.
  const draggable = useMediaQuery(finePointerQuery)
  const moveItems = onClose !== undefined || !draggable

  const pending = useInboxPending().data
  const unread = useMemo(() => unreadNotes(pending?.unread ?? []), [pending])
  const asking = useMemo(() => new Set((pending?.questions ?? []).flatMap(({ message }) => (message.task ? [message.task.taskId] : []))), [pending])
  const waitingProjects = useMemo(() => new Set((pending?.questions ?? []).flatMap(({ projectId }) => (projectId ? [projectId] : []))), [pending])

  const drawings = useDrawings()
  const { create } = useDrawingActions()
  const createDrawing = (projectId: string) => {
    onClose?.()
    tree.showDrawings(projectId, true)
    create(projectId)
  }

  const names = new Map<string, string>()
  for (const { data } of tree.projectAgents) for (const agent of data?.agents ?? []) names.set(agent.id, agent.name)
  for (const agent of tree.platformAgents) names.set(agent.id, agent.name)
  const nameOf = (agentId: string) => names.get(agentId)

  const offline = !projects && (!reachable || isUnreachable(projectsError))
  const showWaiting = !offline && waiting.length > 0
  useSteadyScroll(treeRef, showWaiting ? waiting.length : 0)
  const desktop = hasInsetTitleBar()
  const newProject = tree.activeProject ?? projectList.find((project) => project.isDefault) ?? projectList[0] ?? null

  const brand = (
    <Link to="/" onClick={onClose} className="truncate rounded-[4px] outline-none focus-visible:shadow-focus">
      <BrandWordmark />
    </Link>
  )
  const close = onClose && (
    <button type="button" aria-label={text.closeMenu} title={text.closeMenu} onClick={onClose} className={iconButton}>
      <XIcon aria-hidden="true" className="size-4" strokeWidth={1.75} />
    </button>
  )

  return (
    <nav aria-label={text.nav} className="flex h-full w-full flex-col bg-sidebar-bg text-sidebar-fg">
      {/* In line with the page's bar. On macOS it drags the window, whose own buttons are in it. */}
      <div
        style={{ paddingLeft: close ? (windowButtons ? sideButtonLeft(true) : 16) : besideSideButton(windowButtons) }}
        className={cn(
          'flex h-14 shrink-0 items-center gap-2 pt-2 pr-2',
          desktop && 'window-drag',
          close && !windowButtons && 'flex-row-reverse justify-between',
          !windowButtons && 'motion-safe:transition-[padding] motion-safe:duration-200',
        )}
      >
        {close}
        {brand}
      </div>

      <div className={cn('flex shrink-0 gap-1 px-2', showWaiting && 'pb-3')}>
        <NewMenu
          project={newProject}
          reachable={reachable}
          open={newOpen}
          onOpenChange={onNewOpenChange}
          onNavigate={onClose}
          onCreateAgent={setCreatingAgent}
          onCreateProject={() => setCreatingProject(true)}
        />
        <button type="button" aria-label={text.palette.open} title={`${t.leftSide.search} (${text.paletteShortcut(mac)})`} onClick={onOpenPalette} className={iconButton}>
          <SearchIcon aria-hidden="true" className="size-4" strokeWidth={1.75} />
        </button>
      </div>

      {showWaiting && (
        <div className="shrink-0 px-2">
          <WaitingBlock things={waiting} now={now} openId={openWaitingId} onOpen={onOpenWaiting} />
        </div>
      )}

      {/* Its rows fade out at both ends; the scroll padding keeps a row that is brought into view clear of that. */}
      {/* Positioned so sr-only text inside rows scrolls with the list instead of stretching the page. */}
      <div ref={treeRef} data-sidebar-scroll className="no-scrollbar relative min-h-0 flex-1 scroll-pt-6 scroll-pb-8 overflow-x-hidden overflow-y-auto px-2 pt-4 pb-6 [mask-image:linear-gradient(to_bottom,transparent,#000_16px,#000_calc(100%-24px),transparent)]">
        {offline ? (
          <SidebarSkeleton />
        ) : (
          <>
            {!projects && !projectsError && <p className="px-2 text-[12px] leading-4 text-sidebar-muted">{t.common.loading}</p>}
            {!projects && projectsError ? <ErrorAlert error={projectsError} className="text-[13px]" /> : null}
            {projects?.length === 0 && (
              <div className="px-2 text-[12px] leading-4 text-sidebar-muted">
                <p>{text.noProjects}</p>
                <button
                  type="button"
                  disabled={!reachable}
                  onClick={() => setCreatingProject(true)}
                  className="mt-2 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] bg-sidebar-raised px-3 text-[12px] font-medium text-sidebar-fg outline-none hover:bg-sidebar-raised-hover focus-visible:shadow-focus disabled:opacity-40"
                >
                  <NavIcon name="plus" className="size-3 [stroke-width:2.4]" />
                  {text.tree.newProject}
                </button>
              </div>
            )}

            {projectList.length > 0 && (
              <ul aria-label={text.groups.projects} className="relative">
                {projectList.map((project, index) => {
                  const mine = here.projectName === project.name
                  const agents = tree.projectAgents[index]
                  const list = agents?.data?.agents ?? []
                  const expanded = tree.expanded.has(project.id)
                  const projectTasks = tasks?.projects.get(project.id) ?? []
                  const projectDrawings = drawings?.filter(({ projectId }) => projectId === project.id) ?? []
                  const tasksFolded = tree.foldedTasks.includes(project.id)
                  const taskShown = mine && !tasksFolded && projectTasks.slice(0, TASKS_SHOWN).some((task) => task.id === here.taskId)
                  return (
                    <ProjectSection
                      key={project.id}
                      project={project}
                      index={index}
                      count={projectList.length}
                      reorder={reorder}
                      moveItems={moveItems}
                      expanded={expanded}
                      apart={index > 0 && tree.expanded.has(projectList[index - 1].id)}
                      current={mine && here.projectAgentId === null && !(expanded && taskShown)}
                      loading={expanded && (agents?.isPending ?? false)}
                      error={agents?.isError ? agents.error : null}
                      empty={agents?.isSuccess === true && list.length === 0}
                      waits={waitingProjects.has(project.id)}
                      reachable={reachable}
                      rowRef={activeRowRef}
                      onToggle={tree.toggleProject}
                      onCreateAgent={(target) => setCreatingAgent({ kind: 'project', project: target })}
                      onCreateDrawing={createDrawing}
                      onSelect={onClose}
                      drawings={
                        <DrawingRows
                          project={project}
                          drawings={projectDrawings}
                          open={tree.openDrawings.includes(project.id)}
                          reachable={reachable}
                          onOpenChange={tree.showDrawings}
                          onCreate={createDrawing}
                          onSelect={onClose}
                        />
                      }
                    >
                      <TaskRows
                        project={project}
                        tasks={projectTasks}
                        folded={tasksFolded}
                        last={list.length === 0 && projectDrawings.length === 0}
                        onFold={tree.toggleTasks}
                        nameOf={nameOf}
                        asking={asking}
                        unread={unread.tasks}
                        now={now}
                        currentTaskId={mine ? here.taskId : null}
                        rowRef={activeRowRef}
                        onSelect={onClose}
                      />
                      {list.length > 0 && (
                        <AgentRows
                          agents={list}
                          scope={{ kind: 'project', project }}
                          scopeKey={project.id}
                          label={text.tree.projectAgents(project.name)}
                          unread={unread.agents}
                          now={now}
                          currentAgentId={mine ? here.projectAgentId : null}
                          last={projectDrawings.length === 0}
                          rowRef={activeRowRef}
                          reorder={reorder}
                          moveItems={moveItems}
                          onSelect={onClose}
                        />
                      )}
                    </ProjectSection>
                  )
                })}
                <DropLine drag={reorder.drag} list={PROJECTS} />
              </ul>
            )}

            <section aria-labelledby={platformHeadingId} className="mt-5">
              <div className={cn('group/platform', headingClass)}>
                <LayersIcon aria-hidden="true" className="size-3.5 place-self-center text-sidebar-group" strokeWidth={2} />
                <h2 id={platformHeadingId} className="truncate">
                  {text.groups.platformAgents}
                </h2>
                <button
                  type="button"
                  aria-label={text.tree.newPlatformAgent}
                  title={text.tree.newPlatformAgent}
                  disabled={!reachable}
                  onClick={() => setCreatingAgent({ kind: 'platform' })}
                  className={cn(headingButtonClass, '-mr-1', tree.platformAgents.length > 0 && 'opacity-0 group-hover/platform:opacity-100 focus-visible:opacity-100')}
                >
                  <NavIcon name="plus" className="size-3.5 [stroke-width:2.2]" />
                </button>
              </div>
              {tree.platform.isPending && <p className="px-2 text-[12px] leading-4 text-sidebar-muted">{t.common.loading}</p>}
              {tree.platform.isError && <ErrorAlert error={tree.platform.error} className="text-[13px]" />}
              {tree.platform.isSuccess && tree.platformAgents.length === 0 && <p className="py-2 pr-2 pl-7 text-[12px] leading-4 text-sidebar-muted">{t.agents.empty}</p>}
              {tree.platformAgents.length > 0 && (
                <AgentRows
                  agents={tree.platformAgents}
                  scope={{ kind: 'platform' }}
                  scopeKey={PLATFORM}
                  labelledBy={platformHeadingId}
                  unread={unread.agents}
                  now={now}
                  currentAgentId={here.platformAgentId}
                  rowRef={activeRowRef}
                  reorder={reorder}
                  moveItems={moveItems}
                  onSelect={onClose}
                />
              )}
            </section>
          </>
        )}
      </div>

      <div className="flex min-w-0 shrink-0 flex-col gap-1.5 [&>*:not(:last-child)]:mx-2">
        <ConnectionStatus compact />
        <UpdateNotice />
        <UserMenu onNavigate={onClose} />
      </div>

      <p aria-live="polite" data-moved className="sr-only">
        {tree.moved}
      </p>

      {creatingProject && <CreateProjectDialog onClose={() => setCreatingProject(false)} />}
      {creatingAgent && <CreateAgentDialog scope={creatingAgent} onClose={() => setCreatingAgent(null)} />}
    </nav>
  )
}
