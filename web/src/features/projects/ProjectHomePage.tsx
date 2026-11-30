import { useMemo, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { ArrowRightIcon, FolderOpenIcon, PlusIcon } from 'lucide-react'
import { reachability, type Schemas } from '@/api/client'
import { pendingTotal, useInboxPending } from '@/api/console-inbox'
import { useProjectLocalDirectories } from '@/api/local-mode'
import { useAgents, useUsage } from '@/api/queries'
import { tasksPath, useProjectTaskCounts, useProjectTasks } from '@/api/tasks'
import { useSidebarControl } from '@/app/sidebar-context'
import { AgentAvatar } from '@/components/AgentAvatar'
import { ErrorAlert } from '@/components/ErrorAlert'
import { ManagerBadge } from '@/components/ManagerBadge'
import { PageFrame, SidebarExpandButton } from '@/components/PageHeader'
import { RuntimeMark } from '@/components/RuntimeBadge'
import { PageBody, Sheet } from '@/components/Sheet'
import { Button } from '@/components/ui/button'
import { CreateAgentDialog } from '@/features/agents/CreateAgentDialog'
import { BackgroundCountTag } from '@/features/chat/BackgroundTasks'
import { PendingSection } from '@/features/console-inbox/PendingSection'
import { hasInsetTitleBar } from '@/features/desktop/desktop'
import { ComputerSwitcher } from '@/features/devices/ComputerSwitcher'
import { sumUsage, usageRangeStart } from '@/features/overview/usage'
import { TaskBadge } from '@/features/tasks/TaskBadge'
import { currentNodesOf } from '@/features/tasks/workflow-steps'
import { t } from '@/i18n'
import { agentPath } from '@/lib/scope'
import { cn } from '@/lib/utils'
import { ProjectTabs } from './ProjectTabs'
import { useScope } from './scope-context'

const UNFINISHED_STATUSES = new Set<Schemas['TaskStatus']>(['preparing', 'running', 'waiting', 'blocked'])

function agentPriority(agent: Schemas['AgentListItem'], hasPending: boolean): number {
  if (hasPending) return 0
  if (agent.busy) return 1
  if (agent.backgroundTaskCount > 0) return 2
  if (agent.sleep?.state === 'sleeping') return 3
  return 4
}

export function ProjectHomePage() {
  const scope = useScope()
  if (scope.kind !== 'project') return null
  return <ProjectHomeView key={scope.project.id} project={scope.project} />
}

function ProjectHomeView({ project }: { project: Schemas['Project'] }) {
  const copy = t.projects.home
  const { collapsed } = useSidebarControl()
  const desktop = hasInsetTitleBar()
  const reachable = useSyncExternalStore(reachability.subscribe, reachability.isReachable)
  const [creating, setCreating] = useState(false)

  const agentsQuery = useAgents(project.id)
  const pendingQuery = useInboxPending()
  const taskCountsQuery = useProjectTaskCounts(project.id)
  const tasksQuery = useProjectTasks(project.id)
  const localDirsQuery = useProjectLocalDirectories(project.id)
  const todayUsageQuery = useUsage('today', () => usageRangeStart('today').toISOString(), { projectId: project.id })

  const agents = useMemo(() => agentsQuery.data?.agents ?? [], [agentsQuery.data?.agents])
  const agentCount = agentsQuery.data ? agents.length : project.agentCount
  const localDirs = localDirsQuery.data?.directories ?? []

  // Pending "needs you" items belonging to this project (both regular Agents and task instances).
  const projectPendingQuestions = useMemo(
    () => (pendingQuery.data?.questions ?? []).filter((item) => item.projectId === project.id),
    [pendingQuery.data?.questions, project.id],
  )
  const projectPendingUnread = useMemo(
    () => (pendingQuery.data?.unread ?? []).filter((item) => item.projectId === project.id),
    [pendingQuery.data?.unread, project.id],
  )
  const needsYouCount = projectPendingQuestions.length + projectPendingUnread.length

  const { pendingByAgent, pendingPreviewByAgent } = useMemo(() => {
    const byAgent = new Map<string, number>()
    for (const row of pendingQuery.data?.byAgent ?? []) {
      if (row.projectId === project.id) {
        const total = pendingTotal(row)
        if (total > 0) byAgent.set(row.agentId, total)
      }
    }
    const preview = new Map<string, string>()
    for (const item of [...projectPendingQuestions, ...projectPendingUnread]) {
      if (item.message.task) continue
      const fromId = item.message.from.kind === 'agent' ? item.message.from.id : null
      if (fromId && !preview.has(fromId)) {
        preview.set(fromId, item.message.preview)
      }
    }
    return { pendingByAgent: byAgent, pendingPreviewByAgent: preview }
  }, [pendingQuery.data?.byAgent, project.id, projectPendingQuestions, projectPendingUnread])

  const activeTasks = useMemo(() => {
    const all = tasksQuery.data?.pages.flatMap((page) => page.tasks) ?? []
    const seen = new Map<string, Schemas['TaskSummary']>()
    for (const task of all) {
      if (UNFINISHED_STATUSES.has(task.status)) seen.set(task.id, task)
    }
    return [...seen.values()]
  }, [tasksQuery.data?.pages])

  const activeTaskByAgent = useMemo(() => {
    const map = new Map<string, { number: number; step: string | null }>()
    for (const task of activeTasks) {
      for (const node of currentNodesOf(task)) {
        if (node.agentId && !map.has(node.agentId)) {
          map.set(node.agentId, { number: task.number, step: node.stepTitle || node.stepId || null })
        }
      }
    }
    return map
  }, [activeTasks])

  const sortedAgents = useMemo(() => {
    return [...agents].sort(
      (a, b) => agentPriority(a, pendingByAgent.has(a.id)) - agentPriority(b, pendingByAgent.has(b.id)),
    )
  }, [agents, pendingByAgent])

  const activeTaskCount = taskCountsQuery.data
    ? taskCountsQuery.data.preparing + taskCountsQuery.data.running + taskCountsQuery.data.waiting
    : activeTasks.filter((task) => task.status !== 'blocked').length
  const blockedTaskCount = taskCountsQuery.data?.blocked ?? 0
  const todayTokens = todayUsageQuery.data ? sumUsage(todayUsageQuery.data.rows).total : undefined
  const todayUsageText =
    todayTokens === undefined ? '—' : todayTokens === 0 ? '0' : t.stats.wan(todayTokens)

  const projectScope = { kind: 'project' as const, project }
  const statsHref = `/stats?${new URLSearchParams({ project: project.name })}`

  return (
    <PageFrame>
      <header
        data-project-header
        className={cn(
          'grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 border-b border-hairline bg-surface-canvas px-3.5 py-1.5 nav:flex nav:h-12 nav:flex-nowrap nav:items-center nav:gap-3 nav:px-6 nav:py-0',
          desktop && 'window-drag',
          collapsed && desktop && 'nav:pl-[84px]',
        )}
      >
        <div className="col-start-1 row-start-1 flex min-w-0 items-center gap-2 nav:flex-1">
          <SidebarExpandButton />
          <FolderOpenIcon aria-hidden="true" className="size-4 shrink-0 text-ink-500" strokeWidth={1.9} />
          <span title={project.name} className="min-w-0 truncate text-[15.5px] leading-6 font-semibold tracking-[-0.01em] text-ink">
            {project.name}
          </span>
          <span className="shrink-0 text-[13px] text-ink-500">{copy.kindLabel}</span>
          {project.isDefault && (
            <span className="shrink-0 rounded-full bg-cta-bg px-2 text-[11.5px] leading-[20px] font-semibold text-cta-fg">
              {t.projects.settings.defaultBadge}
            </span>
          )}
        </div>
        <ProjectTabs project={project} className="col-span-2 row-start-2 flex nav:inline-flex" />
        <ComputerSwitcher placement="desktop" className="max-nav:hidden nav:shrink-0" />
      </header>

      <Sheet className="flex-1">
        <PageBody width="wide" innerClassName="flex flex-col gap-5 pb-12">
          {/* Project title, subtitle (Agent count + bound local directory), and quick create Agent action */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="truncate text-[24px] leading-tight font-bold tracking-[-0.02em] text-ink">
                {project.name}
              </h1>
              <p className="mt-1 text-[13.5px] text-ink-500 [overflow-wrap:anywhere]">
                {[
                  t.projects.switcher.agentCount(agentCount),
                  localDirs.length > 0 ? copy.localFolder(localDirs[0].path, localDirs.length - 1) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <Button size="sm" disabled={!reachable} onClick={() => setCreating(true)} className="shrink-0">
              <PlusIcon aria-hidden="true" className="size-3.5" strokeWidth={2.5} />
              {t.agents.create}
            </Button>
          </div>

          {/* 3-card KPI summary strip matching the approved mockup */}
          <section aria-label={copy.summaryLabel} className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
            <div className="flex flex-col justify-between rounded-card border border-hairline bg-surface-control px-4 py-3.5 shadow-surface">
              <span className="text-[12.5px] font-medium text-ink-500">{copy.cards.needsYou}</span>
              <span
                className={cn(
                  'mt-1.5 font-display-latin text-[26px] leading-none font-bold tabular-nums',
                  needsYouCount > 0 ? 'text-red-text' : 'text-ink',
                )}
              >
                {needsYouCount}
              </span>
            </div>

            <Link
              to={tasksPath(project.name)}
              className="group flex flex-col justify-between rounded-card border border-hairline bg-surface-control px-4 py-3.5 no-underline shadow-surface transition-colors outline-none hover:border-hairline-strong hover:bg-surface-hover/40 focus-visible:shadow-focus"
            >
              <span className="flex items-center justify-between gap-2 text-[12.5px] font-medium text-ink-500">
                <span>{copy.cards.activeTasks}</span>
                {blockedTaskCount > 0 && (
                  <span className="text-[11.5px] font-semibold text-red-text">{copy.cards.blockedNote(blockedTaskCount)}</span>
                )}
              </span>
              <span
                className={cn(
                  'mt-1.5 font-display-latin text-[26px] leading-none font-bold tabular-nums',
                  activeTaskCount > 0 ? 'text-riso-blue' : 'text-ink',
                )}
              >
                {activeTaskCount}
              </span>
            </Link>

            <Link
              to={statsHref}
              className="group flex flex-col justify-between rounded-card border border-hairline bg-surface-control px-4 py-3.5 no-underline shadow-surface transition-colors outline-none hover:border-hairline-strong hover:bg-surface-hover/40 focus-visible:shadow-focus"
            >
              <span className="text-[12.5px] font-medium text-ink-500">{copy.cards.todayUsage}</span>
              <span className="mt-1.5 font-display-latin text-[26px] leading-none font-bold text-ink tabular-nums">
                {todayUsageText}
              </span>
            </Link>
          </section>

          {/* Items needing your reply in this project */}
          <PendingSection scope={{ projectId: project.id }} />

          {/* Running / unfinished tasks in this project */}
          {activeTasks.length > 0 && (
            <section aria-label={copy.activeTasksTitle} className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[13.5px] font-semibold text-ink">{copy.activeTasksTitle}</h2>
                <Link
                  to={tasksPath(project.name)}
                  className="inline-flex items-center gap-1 text-[12.5px] font-medium text-ink-500 no-underline hover:text-ink hover:underline"
                >
                  {copy.viewAllTasks}
                  <ArrowRightIcon aria-hidden="true" className="size-3" strokeWidth={2.2} />
                </Link>
              </div>
              <ul className="divide-y divide-hairline overflow-hidden rounded-card border border-hairline bg-surface-control shadow-surface">
                {activeTasks.slice(0, 5).map((task) => {
                  const nodes = currentNodesOf(task)
                  const stepLabel = nodes.map((node) => node.stepTitle || node.stepId).filter(Boolean).join(' · ')
                  return (
                    <li key={task.id} className="min-w-0">
                      <Link
                        to={`${tasksPath(project.name)}/${task.id}`}
                        className="flex items-center gap-3 px-4 py-2.5 text-[14px] text-ink no-underline transition-colors outline-none hover:bg-surface-hover/50 focus-visible:shadow-focus"
                      >
                        <span className="shrink-0 font-mono text-[12px] font-medium text-ink-500 tabular-nums">
                          {t.tasks.numberLabel(task.number)}
                        </span>
                        <span title={task.title || task.id} className="min-w-0 flex-1 truncate font-semibold">
                          {task.title || task.id}
                        </span>
                        <TaskBadge status={task.status} />
                        {stepLabel && (
                          <span className="hidden max-w-[160px] shrink-0 truncate rounded-stamp border border-hairline bg-surface-subtle px-1.5 text-[11.5px] leading-5 font-medium text-ink-700 sm:inline-block">
                            {stepLabel}
                          </span>
                        )}
                        <time dateTime={task.updatedAt} className="hidden shrink-0 font-mono text-[12px] text-ink-500 tabular-nums md:inline">
                          {t.tasks.updatedAt(task.updatedAt)}
                        </time>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          {/* Project Agents list with live state pills */}
          <section aria-label={copy.agentsTitle} className="flex flex-col gap-2">
            <h2 className="sr-only">{copy.agentsTitle}</h2>
            <ErrorAlert error={agentsQuery.error} />
            {agentsQuery.isPending && (
              <p className="text-[13.5px] text-ink-500">{t.common.loading}</p>
            )}
            {agentsQuery.isSuccess && sortedAgents.length === 0 && (
              <div className="flex flex-col items-center gap-3 rounded-card border border-hairline bg-surface-control px-6 py-10 text-center shadow-surface">
                <p className="text-[14.5px] font-medium text-ink">{copy.emptyAgents}</p>
                <p className="text-[13.5px] text-ink-500">{t.projects.empty.projectNote}</p>
                <Button size="sm" disabled={!reachable} onClick={() => setCreating(true)}>
                  <PlusIcon aria-hidden="true" className="size-3.5" strokeWidth={2.5} />
                  {t.agents.create}
                </Button>
              </div>
            )}
            {sortedAgents.length > 0 && (
              <ul
                aria-label={copy.agentsTitle}
                className="divide-y divide-hairline overflow-hidden rounded-card border border-hairline bg-surface-control shadow-surface"
              >
                {sortedAgents.map((agent) => {
                  const hasPending = pendingByAgent.has(agent.id)
                  const sleeping = !agent.busy && agent.sleep?.state === 'sleeping' && agent.sleep.wakeAt ? agent.sleep : null
                  const activeTask = activeTaskByAgent.get(agent.id)
                  const pill = hasPending
                    ? { label: copy.agentStates.needsReply, className: 'bg-tint-red text-red-text' }
                    : agent.busy
                      ? { label: copy.agentStates.replying, className: 'bg-surface-active text-riso-blue' }
                      : sleeping
                        ? { label: copy.agentStates.sleeping, className: 'bg-surface-subtle text-ink-700' }
                        : { label: copy.agentStates.idle, className: 'bg-surface-subtle text-ink-700' }
                  const rightDetail = hasPending
                    ? pendingPreviewByAgent.get(agent.id)
                    : activeTask
                      ? copy.taskRef(activeTask.number, activeTask.step)
                      : sleeping
                        ? t.sleep.until(sleeping.wakeAt!)
                        : `${agent.model.provider} / ${agent.model.modelId}`

                  return (
                    <li key={agent.id} className="min-w-0">
                      <Link
                        to={agentPath(projectScope, agent.id, 'chat')}
                        className="flex items-center gap-3 px-4 py-3 text-[14.5px] text-ink no-underline transition-colors outline-none hover:bg-surface-hover/50 focus-visible:shadow-focus"
                      >
                        <AgentAvatar
                          size="sm"
                          id={agent.id}
                          busy={agent.busy}
                          sleeping={Boolean(sleeping)}
                        />
                        <span title={agent.name} className="min-w-0 shrink truncate font-semibold">
                          {agent.name}
                        </span>
                        {agent.isManager && <ManagerBadge size="sm" className="shrink-0" />}
                        <span
                          className={cn(
                            'inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[12px] leading-4 font-semibold whitespace-nowrap',
                            pill.className,
                          )}
                        >
                          {pill.label}
                        </span>
                        {!agent.busy && <BackgroundCountTag count={agent.backgroundTaskCount} />}
                        <span className="ml-auto flex min-w-0 items-center gap-2">
                          {rightDetail && (
                            <span title={rightDetail} className="hidden max-w-[320px] min-w-0 truncate text-[13px] text-ink-500 sm:inline">
                              {rightDetail}
                            </span>
                          )}
                          <RuntimeMark runtime={agent.runtime} />
                        </span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </PageBody>
      </Sheet>
      {creating && <CreateAgentDialog scope={projectScope} onClose={() => setCreating(false)} />}
    </PageFrame>
  )
}
