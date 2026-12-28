import { useState } from 'react'
import { FolderIcon, GitForkIcon, SearchIcon } from 'lucide-react'
import { Link } from 'react-router'
import type { Schemas } from '@/api/client'
import { useInboxPending } from '@/api/console-inbox'
import { useAgents } from '@/api/queries'
import { tasksPath } from '@/api/tasks'
import { AgentAvatar, type AgentMood } from '@/components/AgentAvatar'
import { LiveDot, PageFrame, PageHeader } from '@/components/PageHeader'
import { PageBody, Sheet } from '@/components/Sheet'
import { Button } from '@/components/ui/button'
import { PendingBadge } from '@/features/console-inbox/PendingBadge'
import { ProjectTabs } from '@/features/projects/ProjectTabs'
import { useScope } from '@/features/projects/scope-context'
import { t } from '@/i18n'
import { projectBase } from '@/lib/scope'
import { usePhoneShell } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { barButtonClass } from '@/features/phone/phone-shell'
import { TaskBadge } from './TaskBadge'
import { TaskListBody, TaskListToolbar, TaskProgress } from './TaskList'
import { branchParts } from './branch-name'
import { TASK_GRID } from './task-filters'
import { reasonText } from './task-reason'
import { useNeedsYouTasks } from './needs-you'
import { useTaskListView } from './useTaskListView'
import { useTaskLive } from './useTaskLive'
import { currentNodesOf } from './workflow-steps'

type Task = Schemas['TaskSummary']

export function TasksPage() {
  const scope = useScope()
  if (scope.kind !== 'project') return null
  return <ProjectTasks project={scope.project} />
}

// Project tasks: compact single-row PageHeader with the progress and live status, the list bar (status tabs with exact
// counts, responsible Agent, search, order; all kept in the URL), and a full-width CSS Grid table with page numbers
// inside PageBody. A task change in the project re-reads the page and its counts.
function ProjectTasks({ project }: { project: Schemas['Project'] }) {
  const view = useTaskListView(project, undefined)
  const agents = useAgents(project.id)
  const connection = useTaskLive(project.id, true)
  // Pending for you: questions and new messages the task's instances sent to @console.
  const pending = useInboxPending()
  const pendingByTask = new Map((pending.data?.byTask ?? []).map((row) => [row.taskId, row]))
  const agentOptions = (agents.data?.agents ?? []).map((agent) => ({ id: agent.id, name: agent.name }))
  const agentName = (id: string) => agents.data?.agents.find((agent) => agent.id === id)?.name ?? id
  const counts = view.query.data?.counts
  const phone = usePhoneShell()
  const [filtersOpen, setFiltersOpen] = useState(() => view.state.q !== '' || view.state.agent !== '')
  const needsYou = useNeedsYouTasks(project.id, phone, view.state)

  return (
    <PageFrame>
      <PageHeader
        crumbs={[{ label: project.name, to: projectBase(project.name) }]}
        title={t.tasks.title}
        actions={<ProjectTabs project={project} />}
        phone={{ hideMeta: true, hideActions: true, right: <TaskFiltersButton open={filtersOpen} onToggle={() => setFiltersOpen((open) => !open)} /> }}
      >
        {counts && <TaskProgress counts={counts} />}
        <LiveDot state={connection === 'open' ? 'open' : connection === 'connecting' ? 'connecting' : 'reconnecting'} label={t.tasks.updating} />
      </PageHeader>
      <TaskListToolbar view={view} agents={agentOptions} phone={phone} filtersOpen={filtersOpen} needsYou={phone ? needsYou.count : undefined} />
      <Sheet className="flex-1">
        <PageBody width="wide" innerClassName="pb-12">
          <TaskListBody
            view={view}
            needsYou={phone ? needsYou : undefined}
            empty={
              <section className="flex flex-col items-start gap-3 py-8">
                <p className="text-[13px] text-ink-500">{t.tasks.intro}</p>
                <p className="text-[14.5px] font-medium text-ink">{t.tasks.empty}</p>
                <Button asChild variant="secondary" size="sm">
                  <Link to={project.managerAgentId ? `/p/${encodeURIComponent(project.name)}/agents/${project.managerAgentId}/chat` : `/p/${encodeURIComponent(project.name)}/settings`}>
                    {project.managerAgentId ? t.tasks.manager : t.tasks.settings}
                  </Link>
                </Button>
              </section>
            }
            header={
              // Decorative column header; each row carries screen-reader labels for its fields.
              <div aria-hidden="true" className={cn('hidden border-b border-hairline px-2 pb-2 text-[11.5px] font-medium text-ink-500', TASK_GRID)}>
                <span>{t.tasks.number}</span>
                <span>{t.tasks.task}</span>
                <span>{t.tasks.state}</span>
                <span>{t.tasks.currentNode}</span>
                <span>{t.tasks.responsible}</span>
                <span className="text-right">{t.tasks.updated}</span>
              </div>
            }
            rows={(tasks) => (
              <ul aria-label={t.tasks.title} className="flex flex-col">
                {tasks.map((task) => (
                  <TaskRow key={task.id} task={task} projectName={project.name} agentName={agentName} pending={pendingByTask.get(task.id)} />
                ))}
              </ul>
            )}
          />
        </PageBody>
      </Sheet>
    </PageFrame>
  )
}

// The top bar's search button in the phone shell: shows or hides the search box and the other filters under the status chips.
export function TaskFiltersButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button type="button" aria-label={t.shell.phone.tasks.search} aria-pressed={open} onClick={onToggle} className={cn(barButtonClass, open && 'bg-surface-active')}>
      <SearchIcon aria-hidden="true" className="size-[21px]" strokeWidth={2.2} />
    </button>
  )
}

// One row per task: shared CSS Grid on wide containers and compact 2-row stack on narrow screens.
// Title wins width first; inline branch or Folder copy badge occupies remaining space and yields before the title truncates.
export function TaskRow({
  task,
  projectName,
  agentName,
  pending,
  showProject = false,
  gridClass = TASK_GRID,
  stackBreak = 'sm',
}: {
  task: Task
  projectName: string
  agentName: (id: string) => string
  pending?: Parameters<typeof PendingBadge>[0]['counts']
  showProject?: boolean
  gridClass?: string
  stackBreak?: 'sm' | '@[780px]'
}) {
  const phone = usePhoneShell()
  if (phone) return <PhoneTaskRow task={task} projectName={projectName} agentName={agentName} pending={pending} showProject={showProject} />
  return <WideTaskRow task={task} projectName={projectName} agentName={agentName} pending={pending} showProject={showProject} gridClass={gridClass} stackBreak={stackBreak} />
}

// The faces of the Agents at a task's current steps. A question for the person belongs to one of them; with several steps under way the
// list does not know to which.
function stepMood(task: Task, pending: Parameters<typeof PendingBadge>[0]['counts']): AgentMood {
  if (pending && pending.questions > 0 && currentNodesOf(task).length === 1) return 'wait'
  return task.status === 'running' ? 'busy' : 'idle'
}

// The phone shell's task row: the whole row opens the task; number, state and time on top, the title, then the step and who does it.
function PhoneTaskRow({
  task,
  projectName,
  agentName,
  pending,
  showProject,
}: {
  task: Task
  projectName: string
  agentName: (id: string) => string
  pending?: Parameters<typeof PendingBadge>[0]['counts']
  showProject: boolean
}) {
  const title = task.title || task.id
  const current = currentNodesOf(task)
  const steps = current.map((c) => c.stepTitle || c.stepId).join(' · ')
  const agents = [...new Set(current.map((c) => c.agentId).filter(Boolean))]
  const mood = stepMood(task, pending)
  return (
    <li>
      <Link
        to={`${tasksPath(projectName)}/${task.id}`}
        data-phone-task-row
        className="flex min-w-0 flex-col gap-1 border-b border-hairline px-1 py-3 text-ink no-underline outline-none active:bg-surface-hover focus-visible:shadow-focus"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 font-mono text-[13px] font-semibold text-ink-500 tabular-nums">{t.tasks.numberLabel(task.number)}</span>
          <TaskBadge status={task.status} />
          <PendingBadge counts={pending} />
          {showProject && <span className="min-w-0 truncate text-[12.5px] font-medium text-ink-500">{projectName}</span>}
          <time dateTime={task.updatedAt} className="ml-auto shrink-0 font-mono text-[12.5px] text-ink-500 tabular-nums">
            {t.tasks.updatedAt(task.updatedAt)}
          </time>
        </span>
        <span className="text-[16px] leading-[22px] font-semibold [overflow-wrap:anywhere]">{title}</span>
        {task.reason && <span className={cn('text-[13px] font-medium', task.status === 'blocked' ? 'text-red-text' : 'text-ink-500')}>{reasonText(task)}</span>}
        <span className="flex min-w-0 items-center gap-1.5 text-[13px] text-ink-700">
          {agents.length > 0 ? (
            <>
              <span className="flex shrink-0 items-center -space-x-1">
                {agents.slice(0, 3).map((id) => (
                  <AgentAvatar key={id} size="xs" id={id} mood={mood} />
                ))}
              </span>
              <span className="min-w-0 truncate font-medium">{steps}</span>
              <span aria-hidden="true" className="text-ink-500">
                ·
              </span>
              <span className="min-w-0 truncate text-ink-500">{agents.map(agentName).join(' · ')}</span>
            </>
          ) : (
            <span className="min-w-0 truncate font-mono text-[12.5px] text-ink-500">{task.branch ?? t.tasks.none}</span>
          )}
        </span>
      </Link>
    </li>
  )
}

function WideTaskRow({
  task,
  projectName,
  agentName,
  pending,
  showProject,
  gridClass,
  stackBreak,
}: {
  task: Task
  projectName: string
  agentName: (id: string) => string
  pending?: Parameters<typeof PendingBadge>[0]['counts']
  showProject: boolean
  gridClass: string
  stackBreak: 'sm' | '@[780px]'
}) {
  const title = task.title || task.id
  const current = currentNodesOf(task)
  const parallel = current.length > 1
  const only = current.length === 1 ? current[0] : null
  const stepLabel = only ? (only.stepTitle || only.stepId) : null
  const stepTitleMissing = only ? !only.stepTitle : false
  const parallelSteps = current.map((c) => c.stepTitle || c.stepId).join(' · ')
  const parallelStepsTooltip = current.map((c) => (c.stepTitle && c.stepTitle !== c.stepId ? `${c.stepTitle} (${c.stepId})` : c.stepId)).join(' · ')
  const uniqueAgents = [...new Set(current.map((c) => c.agentId).filter(Boolean))]
  const mood = stepMood(task, pending)
  const hasWorkspaceTag = Boolean(task.branch) || task.workspaceMode === 'copy'
  const contentsClass = stackBreak === 'sm' ? 'sm:contents' : '@[780px]:contents'
  const numWidthClass = stackBreak === 'sm' ? 'sm:w-auto' : '@[780px]:w-auto'
  const timeAlignClass = stackBreak === 'sm' ? 'sm:ml-0 sm:text-right' : '@[780px]:ml-0 @[780px]:text-right'
  return (
    <li
      className={cn(
        'flex flex-col gap-1.5 border-b border-hairline px-2 py-2.5 transition-colors hover:bg-surface-hover/50',
        gridClass,
      )}
    >
      {/* Mobile row 1: number + title/reason stay paired; dissolves into grid tracks 1 & 2 on wide containers. */}
      <span className={cn('flex min-w-0 items-baseline gap-2.5', contentsClass)}>
        <span className={cn('w-10 shrink-0 font-mono text-[12px] font-medium text-ink-500 tabular-nums', numWidthClass)}>
          <span className="sr-only">{t.tasks.number}</span>
          {t.tasks.numberLabel(task.number)}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-[1.4]">
          <span className={cn('min-w-0 items-center', hasWorkspaceTag ? 'grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)]' : 'flex gap-2')}>
            <span className="flex min-w-0 items-center gap-2">
              <Link
                className="min-w-0 truncate text-[13.5px] font-semibold text-ink underline decoration-hairline-strong underline-offset-4 hover:decoration-ink"
                to={`${tasksPath(projectName)}/${task.id}`}
                title={title}
              >
                {title}
              </Link>
              <PendingBadge counts={pending} />
            </span>
            {task.branch && <Branch name={task.branch} />}
            {task.workspaceMode === 'copy' && (
              <span className="@container flex min-w-0 items-center overflow-hidden">
                <span className="ml-2 rounded-stamp border border-hairline bg-tint-blue px-1.5 text-[11px] leading-[18px] font-medium whitespace-nowrap text-riso-blue @max-[84px]:hidden">
                  {t.tasks.workspace.copyLabel}
                </span>
              </span>
            )}
          </span>
          {task.reason && (
            <span title={task.reason} className={cn('truncate text-[12px]', task.status === 'blocked' ? 'text-red-text' : 'text-ink-500')}>
              {reasonText(task)}
            </span>
          )}
        </span>
      </span>
      {/* Mobile row 2: optional project, state, current node, responsible agent and updated time; dissolves into grid tracks on wide containers. */}
      <span className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 pl-[50px]', contentsClass)}>
        {showProject && (
          <span className="min-w-0">
            <span className="sr-only">{t.tasks.projectColumn}</span>
            <Link
              to={projectBase(projectName)}
              title={projectName}
              className="inline-flex max-w-full items-center gap-1 rounded-[6px] border border-hairline-strong bg-surface-control px-1.5 text-[12px] leading-[22px] font-medium text-ink-700 no-underline transition-colors outline-none hover:bg-surface-hover hover:text-ink focus-visible:shadow-focus"
            >
              <FolderIcon aria-hidden="true" className="size-3 shrink-0 text-ink-500" strokeWidth={2} />
              <span className="min-w-0 truncate">{projectName}</span>
            </Link>
          </span>
        )}
        <span className="min-w-0">
          <span className="sr-only">{t.tasks.state}</span>
          <TaskBadge status={task.status} />
        </span>
        <span className="min-w-0">
          <span className="sr-only">{t.tasks.currentNode}</span>
          {parallel ? (
            <span
              data-parallel-steps
              title={parallelStepsTooltip}
              className="inline-flex max-w-full items-center gap-1 rounded-stamp border border-hairline bg-surface-subtle px-1.5 text-[11.5px] leading-[20px] font-medium text-ink-700"
            >
              <GitForkIcon aria-hidden="true" className="size-3 shrink-0 text-ink-500" strokeWidth={2.2} />
              <span className="min-w-0 truncate">{parallelSteps}</span>
            </span>
          ) : stepLabel ? (
            <span
              title={only?.stepId || undefined}
              className={cn(
                'inline-block max-w-full truncate rounded-stamp border border-hairline bg-surface-subtle px-1.5 text-[11.5px] leading-[20px] font-medium text-ink-700',
                stepTitleMissing && 'font-mono font-normal',
              )}
            >
              {stepLabel}
            </span>
          ) : (
            <span className="text-[12px] text-ink-500">{t.tasks.none}</span>
          )}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-ink-700">
          <span className="sr-only">{t.tasks.responsible}</span>
          {uniqueAgents.length > 1 ? (
            <>
              <span className="flex shrink-0 items-center -space-x-1">
                {uniqueAgents.slice(0, 3).map((id) => (
                  <AgentAvatar key={id} size="xs" id={id} mood={mood} />
                ))}
              </span>
              <span className="min-w-0 truncate" title={uniqueAgents.map(agentName).join(' · ')}>
                {uniqueAgents.map(agentName).join(' · ')}
              </span>
            </>
          ) : uniqueAgents.length === 1 ? (
            <>
              <AgentAvatar size="xs" id={uniqueAgents[0]} mood={mood} />
              <span className="min-w-0 truncate" title={agentName(uniqueAgents[0])}>
                {agentName(uniqueAgents[0])}
              </span>
            </>
          ) : (
            <span className="text-ink-500">{t.tasks.none}</span>
          )}
        </span>
        <time dateTime={task.updatedAt} className={cn('ml-auto font-mono text-[12px] text-ink-500 tabular-nums', timeAlignClass)}>
          {t.tasks.updatedAt(task.updatedAt)}
        </time>
      </span>
    </li>
  )
}

// The branch of a task with a worktree, inline in the remaining space after the title: small, muted monospace, middle-truncated down to a
// short stub and hidden visually when too narrow for a readable stub so the title always wins the row width first (the full name stays in
// the hover title and for screen readers).
function Branch({ name }: { name: string }) {
  const { head, tail } = branchParts(name)
  return (
    <span data-testid="task-branch" title={name} className="@container min-w-0 overflow-hidden font-mono text-[11.5px] leading-[18px] text-ink-500">
      <span className="sr-only">{t.tasks.branchLabel(name)}</span>
      {head ? (
        <span aria-hidden="true" className="flex min-w-0 pl-2 @max-[108px]:hidden">
          <span className="min-w-0 truncate">{head}</span>
          <span className="shrink-0 whitespace-pre">{tail}</span>
        </span>
      ) : (
        <span aria-hidden="true" className="block min-w-0 truncate pl-2 @max-[56px]:hidden">
          {tail}
        </span>
      )}
    </span>
  )
}
