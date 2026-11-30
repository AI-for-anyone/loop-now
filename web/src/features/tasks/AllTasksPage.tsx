import { useId, useMemo, useState } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router'
import { api, call, type Schemas } from '@/api/client'
import { useInboxPending } from '@/api/console-inbox'
import { keys, useProjects } from '@/api/queries'
import { fetchProjectTasksPage, taskKeys, useAllProjectTaskCounts } from '@/api/tasks'
import { ErrorAlert } from '@/components/ErrorAlert'
import { PageFrame, PageHeader } from '@/components/PageHeader'
import { SelectChevron } from '@/components/SelectChevron'
import { PageBody, Sheet } from '@/components/Sheet'
import { Button } from '@/components/ui/button'
import { config } from '@/config'
import { sleepProjections } from '@/features/sleep/projection'
import { t } from '@/i18n'
import { segmentedClass } from '@/lib/segmented'
import { cn } from '@/lib/utils'
import { inTaskFilter, TASK_FILTERS, type TaskFilter } from './task-filters'
import { TaskRow } from './TasksPage'

const ALL_TASKS_GRID =
  '@[780px]:grid @[780px]:grid-cols-[48px_minmax(0,1fr)_124px_96px_116px_136px_84px] @[780px]:items-center @[780px]:gap-x-3'

type ExtraPages = Record<string, { tasks: Schemas['TaskSummary'][]; nextCursor: string | null }>

// All-projects tasks list at /tasks: merges tasks across every project (using the existing per-project task and count
// endpoints), shows each task's project on its row, and provides status and project filters.
export function AllTasksPage() {
  const client = useQueryClient()
  const [params, setParams] = useSearchParams()
  const projectsQuery = useProjects()
  const projects = useMemo(() => projectsQuery.data?.projects ?? [], [projectsQuery.data?.projects])
  const projectParam = params.get('project') ?? ''
  const selectedProject = projectParam ? projects.find((p) => p.name === projectParam) ?? null : null
  const targetProjects = useMemo(
    () => (selectedProject ? [selectedProject] : projects),
    [projects, selectedProject],
  )
  const targetIds = useMemo(() => targetProjects.map((p) => p.id), [targetProjects])

  const counts = useAllProjectTaskCounts(targetIds)
  const taskQueries = useQueries({
    queries: targetProjects.map((project) => ({
      queryKey: taskKeys.projectPage(project.id),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchProjectTasksPage(project.id, null, signal),
      refetchInterval: config.agentListPollMs,
      refetchOnWindowFocus: true,
    })),
  })
  const agentQueries = useQueries({
    queries: targetProjects.map((project) => ({
      queryKey: keys.scopeAgents(project.id),
      queryFn: async () =>
        sleepProjections(client).list(
          await call(api.GET('/projects/{projectId}/agents', { params: { path: { projectId: project.id } } })),
        ),
      refetchInterval: config.agentListPollMs,
      refetchOnWindowFocus: true,
    })),
  })

  const [filter, setFilter] = useState<TaskFilter>('all')
  const [extraByProject, setExtraByProject] = useState<ExtraPages>({})
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<unknown>(null)
  const projectSelectId = useId()

  const pending = useInboxPending()
  const pendingByTask = new Map((pending.data?.byTask ?? []).map((row) => [row.taskId, row]))

  const agentNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const query of agentQueries) {
      for (const agent of query.data?.agents ?? []) {
        map.set(agent.id, agent.name)
      }
    }
    return map
  }, [agentQueries])
  const agentName = (id: string) => agentNameById.get(id) ?? id

  const { rows, cursors } = useMemo(() => {
    const seen = new Map<string, { task: Schemas['TaskSummary']; project: Schemas['Project'] }>()
    const nextCursors: { projectId: string; cursor: string }[] = []
    targetProjects.forEach((project, index) => {
      const first = taskQueries[index]?.data
      const extra = extraByProject[project.id]
      for (const task of first?.tasks ?? []) {
        seen.set(task.id, { task, project })
      }
      for (const task of extra?.tasks ?? []) {
        seen.set(task.id, { task, project })
      }
      const cursor = extra ? extra.nextCursor : (first?.nextCursor ?? null)
      if (cursor) nextCursors.push({ projectId: project.id, cursor })
    })
    const sorted = [...seen.values()].sort(
      (a, b) => b.task.updatedAt.localeCompare(a.task.updatedAt) || b.task.id.localeCompare(a.task.id),
    )
    return { rows: sorted, cursors: nextCursors }
  }, [extraByProject, targetProjects, taskQueries])

  const hasNextPage = cursors.length > 0
  const loadMore = async () => {
    if (!hasNextPage || loadingMore) return
    setLoadingMore(true)
    setLoadMoreError(null)
    try {
      const pages = await Promise.all(
        cursors.map(async ({ projectId, cursor }) => ({
          projectId,
          page: await fetchProjectTasksPage(projectId, cursor),
        })),
      )
      setExtraByProject((prev) => {
        const next = { ...prev }
        for (const { projectId, page } of pages) {
          const existing = next[projectId]?.tasks ?? []
          next[projectId] = { tasks: [...existing, ...page.tasks], nextCursor: page.nextCursor }
        }
        return next
      })
    } catch (error) {
      setLoadMoreError(error)
    } finally {
      setLoadingMore(false)
    }
  }

  const selectProject = (name: string) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (name) next.set('project', name)
        else next.delete('project')
        return next
      },
      { replace: true },
    )
  }

  const isPending =
    projectsQuery.isPending ||
    (targetProjects.length > 0 && taskQueries.every((query) => query.isPending))
  const isSuccess =
    projectsQuery.isSuccess &&
    (targetProjects.length === 0 || taskQueries.some((query) => query.isSuccess))
  const firstError = projectsQuery.error ?? taskQueries.find((query) => query.error)?.error ?? loadMoreError

  const more = hasNextPage ? '+' : ''
  const loaded = (which: TaskFilter) => `${rows.filter((row) => inTaskFilter(which, row.task)).length}${more}`
  const counted = (value: number | undefined, which: TaskFilter) => (value === undefined ? loaded(which) : String(value))
  const amount: Record<TaskFilter, string> = {
    all: loaded('all'),
    active: counted(
      counts.total && counts.total.preparing + counts.total.running + counts.total.waiting,
      'active',
    ),
    blocked: counted(counts.total?.blocked, 'blocked'),
    completed: loaded('completed'),
  }
  const shown = rows.filter((row) => inTaskFilter(filter, row.task))
  const blockedCount = Number.parseInt(amount.blocked, 10)

  return (
    <PageFrame>
      <PageHeader crumbs={[{ label: t.shell.global }]} title={t.tasks.title}>
        {isSuccess && (
          <div data-tasks-summary aria-label={t.tasks.progress.title} className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-500">
            <span className="inline-flex items-baseline gap-1">
              <span className="font-mono font-semibold text-ink tabular-nums">{amount.active}</span>
              <span>{t.tasks.progress.active}</span>
            </span>
            <span aria-hidden="true" className="text-ink-500/50">·</span>
            <span className="inline-flex items-baseline gap-1">
              <span className={cn('font-mono font-semibold tabular-nums', blockedCount > 0 ? 'text-red-text' : 'text-ink-700')}>
                {amount.blocked}
              </span>
              <span>{t.tasks.progress.blocked}</span>
            </span>
            <span aria-hidden="true" className="text-ink-500/50">·</span>
            <span className="inline-flex items-baseline gap-1">
              <span className="font-mono font-semibold text-green-text tabular-nums">{amount.completed}</span>
              <span>{t.tasks.progress.completed}</span>
            </span>
          </div>
        )}
      </PageHeader>

      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-3 border-b border-hairline bg-surface-canvas px-4 py-1.5 sm:px-6">
        <div
          role="group"
          aria-label={t.tasks.filters.label}
          className={cn(
            segmentedClass,
            'inline-flex h-8 shrink-0 items-center gap-0.5 overflow-x-auto rounded-input border-hairline bg-surface-subtle p-0.5 no-scrollbar',
          )}
        >
          {TASK_FILTERS.map((item) => {
            const active = item === filter
            return (
              <button
                key={item}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(item)}
                className={cn(
                  'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[calc(var(--skin-radius-input)-2px)] px-2.5 text-[12.5px] whitespace-nowrap transition-colors outline-none focus-visible:shadow-focus',
                  active
                    ? 'bg-surface-control font-semibold text-ink shadow-surface'
                    : 'font-medium text-ink-500 hover:text-ink',
                )}
              >
                {t.tasks.filters[item]}
                <span className={cn('font-mono text-[11px] tabular-nums', active ? 'text-ink-700' : 'text-ink-500')}>
                  {amount[item]}
                </span>
              </button>
            )
          })}
        </div>

        <span className="relative ml-auto inline-flex h-8 max-w-full min-w-0 items-center gap-2 rounded-ticket border border-hairline-strong bg-surface-control pr-1.5 pl-2.5 text-[12.5px] font-medium text-ink focus-within:shadow-focus">
          <label htmlFor={projectSelectId} className="shrink-0 text-ink-500">
            {t.tasks.projectFilter}
          </label>
          <select
            id={projectSelectId}
            value={selectedProject ? selectedProject.name : ''}
            onChange={(event) => selectProject(event.target.value)}
            className="max-w-[180px] min-w-0 cursor-pointer appearance-none truncate bg-transparent pr-[18px] font-medium text-ink outline-none"
          >
            <option value="">{t.tasks.allProjects}</option>
            {projects.map((project) => (
              <option key={project.id} value={project.name}>
                {project.name}
              </option>
            ))}
          </select>
          <SelectChevron />
        </span>
      </div>

      <Sheet className="flex-1">
        <PageBody width="wide" innerClassName="pb-12">
          <ErrorAlert error={firstError} />
          {isPending && <p className="text-[13.5px] text-ink-500">{t.tasks.loading}</p>}
          {isSuccess && !isPending && rows.length === 0 && (
            <section className="flex flex-col items-start gap-2.5 py-8">
              <p className="text-[13px] text-ink-500">{t.tasks.introAll}</p>
              <p className="text-[14.5px] font-medium text-ink">{t.tasks.emptyAll}</p>
            </section>
          )}
          {rows.length > 0 && shown.length === 0 && (
            <section role="status" className="flex flex-col items-start gap-3 rounded-card border border-hairline bg-surface-subtle/50 px-5 py-6">
              <p className="text-[13.5px] text-ink-700">{t.tasks.filteredEmpty}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="secondary" size="xs" onClick={() => setFilter('all')}>
                  {t.tasks.showAll}
                </Button>
                {hasNextPage && (
                  <Button type="button" variant="ghost" size="xs" disabled={loadingMore} onClick={() => void loadMore()}>
                    {t.tasks.more}
                  </Button>
                )}
              </div>
            </section>
          )}
          {shown.length > 0 && (
            <div className="@container min-w-0">
              <div
                aria-hidden="true"
                className={cn(
                  'hidden border-b border-hairline px-2 pb-2 text-[11.5px] font-medium text-ink-500',
                  ALL_TASKS_GRID,
                )}
              >
                <span>{t.tasks.number}</span>
                <span>{t.tasks.task}</span>
                <span>{t.tasks.projectColumn}</span>
                <span>{t.tasks.state}</span>
                <span>{t.tasks.currentNode}</span>
                <span>{t.tasks.responsible}</span>
                <span className="text-right">{t.tasks.updated}</span>
              </div>
              <ul aria-label={t.tasks.title} className="flex flex-col">
                {shown.map(({ task, project }) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    projectName={project.name}
                    agentName={agentName}
                    pending={pendingByTask.get(task.id)}
                    showProject
                    gridClass={ALL_TASKS_GRID}
                    stackBreak="@[780px]"
                  />
                ))}
              </ul>
            </div>
          )}
          {shown.length > 0 && hasNextPage && (
            <Button className="mt-4" variant="secondary" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
              {t.tasks.more}
            </Button>
          )}
        </PageBody>
      </Sheet>
    </PageFrame>
  )
}
