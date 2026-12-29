import { useSyncExternalStore } from 'react'
import { taskMessageProjection, taskMessageRows } from '@/features/tasks/message-projection'
import { type InfiniteData, keepPreviousData, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient, type QueryClient, type UseQueryResult } from '@tanstack/react-query'
import { api, call, type Schemas } from './client'
import type { paths } from './schema.gen'
import { sleepProjections } from '@/features/sleep/projection'
import { config } from '@/config'

// The query of listTasks (GET /tasks): filters, order and page.
export type TaskListQuery = NonNullable<paths['/tasks']['get']['parameters']['query']>

export const taskKeys = {
  // Every numbered task list (both tasks pages); one entry per query.
  lists: () => ['taskList'] as const,
  list: (query: TaskListQuery) => ['taskList', query] as const,
  project: (id: string) => ['projectTasks', id] as const,
  projectPage: (id: string) => ['projectTasks', id, 'first'] as const,
  counts: (projectId: string) => ['projectTaskCounts', projectId] as const,
  detail: (id: string) => ['task', id] as const,
  messages: (taskId: string, nodeRunId?: string) => nodeRunId ? ['taskMessages', taskId, nodeRunId] as const : ['taskMessages', taskId] as const,
}
export const tasksPath = (name: string) => `/p/${encodeURIComponent(name)}/tasks`
export function fetchProjectTasksPage(projectId: string, cursor?: string | null, signal?: AbortSignal) {
  return call(
    api.GET('/projects/{projectId}/tasks', {
      signal,
      params: { path: { projectId }, query: { limit: 20, ...(cursor ? { cursor } : {}) } },
    }),
  )
}
// One numbered page of tasks with the total and the counts by status (GET /tasks). While the next page or filter loads,
// the page shown stays (isPlaceholderData) instead of blanking the table. Task events re-read it (useTaskLive,
// useTaskListLive); it is also re-read when the window regains focus.
export function useTaskList(query: TaskListQuery, enabled = true) {
  return useQuery({
    queryKey: taskKeys.list(query),
    queryFn: ({ signal }) => call(api.GET('/tasks', { signal, params: { query } })),
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: true,
    enabled,
  })
}
export function useProjectTasks(projectId: string) {
  return useInfiniteQuery({
    queryKey: taskKeys.project(projectId),
    queryFn: ({ pageParam, signal }) => fetchProjectTasksPage(projectId, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page: Schemas['TaskPage']) => page.nextCursor ?? undefined,
  })
}
// Tasks in progress: preparing, running and waiting for a reply. Blocked tasks are left out and counted apart: the project home page
// and the tasks pages show them in red as needing a person. The sidebar count next to Tasks, the project home page, the project tasks
// page and the all-tasks page all count with this, so they cannot disagree.
export function activeTaskCount(counts: Schemas['TaskCounts']) {
  return counts.preparing + counts.running + counts.waiting
}
// Counts of the project's unfinished tasks by state, for the in-progress count next to Tasks in the sidebar. There is no push for it:
// it is re-read at the Agent list's interval and when the window regains focus; an open task list or task detail page re-reads it as
// soon as it receives a task change (see useTaskLive).
export function useProjectTaskCounts(projectId: string | undefined) {
  return useQuery({
    queryKey: taskKeys.counts(projectId ?? ''),
    queryFn: ({ signal }) => call(api.GET('/projects/{projectId}/tasks/counts', { signal, params: { path: { projectId: projectId! } } })),
    enabled: projectId !== undefined,
    refetchInterval: config.agentListPollMs,
    refetchOnWindowFocus: true,
  })
}
// Counts of unfinished tasks across multiple projects, sharing each project's taskKeys.counts cache entry.
export function useAllProjectTaskCounts(projectIds: readonly string[]) {
  const results = useQueries({
    queries: projectIds.map((projectId) => ({
      queryKey: taskKeys.counts(projectId),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        call(api.GET('/projects/{projectId}/tasks/counts', { signal, params: { path: { projectId } } })),
      refetchInterval: config.agentListPollMs,
      refetchOnWindowFocus: true,
    })),
  })
  const byProject = new Map<string, Schemas['TaskCounts']>()
  let allLoaded = projectIds.length > 0
  const total: Schemas['TaskCounts'] = { preparing: 0, running: 0, waiting: 0, blocked: 0 }
  let anyLoaded = false
  projectIds.forEach((projectId, index) => {
    const data = results[index]?.data
    if (data) {
      byProject.set(projectId, data)
      anyLoaded = true
      total.preparing += data.preparing
      total.running += data.running
      total.waiting += data.waiting
      total.blocked += data.blocked
    } else {
      allLoaded = false
    }
  })
  return {
    byProject,
    // Sums once every project's counts are read.
    total: allLoaded ? total : undefined,
    // Sums over the projects read so far, for the sidebar count, which shows as soon as one project's counts arrive.
    soFar: anyLoaded ? total : undefined,
    isPending: results.some((result) => result.isPending),
  }
}
function taskQuery(client: QueryClient, taskId: string) {
  return { queryKey: taskKeys.detail(taskId), queryFn: async ({ signal }: { signal: AbortSignal }) => {
    const store = sleepProjections(client)
    const read = () => call(api.GET('/tasks/{taskId}', { signal, params: { path: { taskId } } }))
    let detail = await read()
    // An event may arrive before the first detail. Read committed facts again
    // instead of inventing workflow state from an instance sleep projection.
    if (detail.task.version < store.taskVersion(taskId) && !store.currentTask(taskId)) detail = await read()
    return store.task(detail)
  } }
}
export function useTask(taskId: string, enabled = true) {
  const client = useQueryClient()
  return useQuery({ ...taskQuery(client, taskId), enabled })
}
// The number and title of a few tasks, also of those that have ended (the lists of tasks under way leave them out).
export function useTaskNames(taskIds: readonly string[]): ReadonlyMap<string, Pick<Schemas['TaskSummary'], 'number' | 'title'>> {
  const client = useQueryClient()
  return useQueries({ queries: [...new Set(taskIds)].map((taskId) => taskQuery(client, taskId)), combine: taskNames })
}
const taskNames = (results: UseQueryResult<Schemas['TaskDetail']>[]) =>
  new Map(results.flatMap(({ data }) => (data ? [[data.task.id, { number: data.task.number, title: data.task.title }] as const] : [])))
type MessageHistory = InfiniteData<Schemas['TaskMessagePage'], string | null> & { retainedMessages: Schemas['TaskMessage'][] }
// A partial HTTP page is not a deletion list. Retain previously observed IDs,
// updating their full entity only from the next serialized HTTP result.
export function mergeTaskMessageHistory(previous: MessageHistory | undefined, next: InfiniteData<Schemas['TaskMessagePage'], string | null>): MessageHistory {
  const messages = new Map((previous?.retainedMessages ?? previous?.pages.flatMap(p => p.messages) ?? []).map(message => [message.id, message]))
  for (const page of next.pages) for (const message of page.messages) messages.set(message.id, message)
  return { ...next, retainedMessages: [...messages.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)) }
}
export function useTaskMessages(taskId: string, nodeRunId: string) {
  const client = useQueryClient(), projection = taskMessageProjection(client)
  useSyncExternalStore(projection.subscribe, projection.snapshot)
  const query = useInfiniteQuery({
    queryKey: taskKeys.messages(taskId, nodeRunId),
    queryFn: async ({ pageParam, signal }) => {
      const read = projection.beginRead(taskId, nodeRunId)
      const page = await call(api.GET('/tasks/{taskId}/nodes/{nodeRunId}/messages', { signal, params: { path: { taskId, nodeRunId }, query: { limit: 50, ...(pageParam ? { cursor: pageParam } : {}) } } }))
      return { ...page, messages: projection.reconcile(read, page.messages) }
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page: Schemas['TaskMessagePage']) => page.nextCursor ?? undefined,
    structuralSharing: (old, next) => mergeTaskMessageHistory(old as MessageHistory | undefined, next as InfiniteData<Schemas['TaskMessagePage'], string | null>),
    select: data => data as MessageHistory,
  })
  const rows = taskMessageRows(query.data?.retainedMessages ?? [], projection.messages(taskId, nodeRunId), nodeRunId)
  return { ...query, data: query.data || rows.length ? { ...(query.data ?? { pages: [], pageParams: [] }), retainedMessages: rows } : undefined }
}
export function useTaskAction(taskId: string, projectId: string) {
  const client = useQueryClient()
  return useMutation({
    retry: false,
    mutationFn: (action: { kind: 'retry'; body: Schemas['TaskRetryInput'] } | { kind: 'cancel'; body: Schemas['TaskCancelInput'] }) =>
      action.kind === 'retry'
        ? call(api.POST('/tasks/{taskId}/retry', { params: { path: { taskId } }, body: action.body }))
        : call(api.POST('/tasks/{taskId}/cancel', { params: { path: { taskId } }, body: action.body })),
    onSuccess: (detail) => {
      client.setQueryData(taskKeys.detail(taskId), sleepProjections(client).task(detail))
      void client.invalidateQueries({ queryKey: taskKeys.messages(taskId) })
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: taskKeys.project(projectId) })
      void client.invalidateQueries({ queryKey: taskKeys.lists() })
      void client.invalidateQueries({ queryKey: taskKeys.counts(projectId) })
      void client.invalidateQueries({ queryKey: taskKeys.detail(taskId) })
      void client.invalidateQueries({ queryKey: ['inboxThread'] })
    },
  })
}
// For a person: removes the worktree an ended task kept because removing it would lose work. 409 task_workspace_not_kept when the
// task has not ended or the worktree is no longer kept.
export function removeTaskWorkspace(taskId: string, actionId: string) {
  return call(api.POST('/tasks/{taskId}/workspace/remove', { params: { path: { taskId } }, body: { actionId } }))
}
export function useRemoveTaskWorkspace(taskId: string, projectId: string) {
  const client = useQueryClient()
  return useMutation({
    retry: false,
    mutationFn: (actionId: string) => removeTaskWorkspace(taskId, actionId),
    onSuccess: (detail) => { client.setQueryData(taskKeys.detail(taskId), sleepProjections(client).task(detail)) },
    // A 409 means the task changed meanwhile: reading it again shows the current state instead of an error.
    onSettled: () => {
      void client.invalidateQueries({ queryKey: taskKeys.detail(taskId) })
      void client.invalidateQueries({ queryKey: taskKeys.project(projectId) })
      void client.invalidateQueries({ queryKey: taskKeys.lists() })
    },
  })
}
// Only platform-owned artifact paths are turned into links; credentials and host paths have no URL fallback.
export function artifactUrl(artifact: Schemas['TaskArtifact']) {
  return `/tasks/${encodeURIComponent(artifact.taskId)}/artifacts/${encodeURIComponent(artifact.id)}`
}
