import { useQueries } from '@tanstack/react-query'
import { api, call, type Schemas } from '@/api/client'
import { useInboxPending } from '@/api/console-inbox'
import { taskNodePermissionKeys } from '@/api/permissions'
import { taskKeys, useTaskList, type TaskListQuery } from '@/api/tasks'
import type { TaskListState } from './task-list-params'
import { currentNodesOf } from './workflow-steps'

type Task = Schemas['TaskSummary']

const ACTIVE: Schemas['TaskStatus'][] = ['preparing', 'running', 'waiting']
// The largest page the task list gives; every page of active tasks is read.
const PAGE_SIZE = 100
// How often a step's waiting approvals are read again while the list is open (the project's task events do not carry them).
const APPROVALS_POLL_MS = 10_000

// The list's search, as the server matches it (GET /tasks q): text the title or the branch contains (ASCII letters in any case,
// as SQL LIKE does), or the task number (`12` or `#12`).
const asciiLower = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase())
function matchesSearch(task: Task, search: string): boolean {
  const q = search.trim()
  if (!q) return true
  const needle = asciiLower(q)
  if (asciiLower(task.title).includes(needle) || asciiLower(task.branch ?? '').includes(needle)) return true
  const number = /^#?([0-9]{1,18})$/.exec(q)?.[1]
  return number !== undefined && task.number === Number(number)
}

// The list's Agent filter, as the server applies it: the Agent of a current step.
const matchesAgent = (task: Task, agent: string) => !agent || task.currentAgentId === agent || task.currentNodes.some((node) => node.agentId === agent)

// The list's order, as the server sorts it.
function compare(state: Pick<TaskListState, 'sort' | 'order'>) {
  const direction = state.order === 'asc' ? 1 : -1
  const key = (task: Task) => (state.sort === 'created' ? task.createdAt : state.sort === 'number' ? String(task.number).padStart(19, '0') : task.updatedAt)
  return (a: Task, b: Task) => direction * (key(a).localeCompare(key(b)) || a.id.localeCompare(b.id))
}

// The tasks that wait for the person now (the phone task list's Needs you): a step asked them a question that is still open, or a
// step's turn waits for their approval. A task that only sleeps until a time is not one of them. projectId limits it to one project;
// the list's search, Agent filter and order apply as they do to the other tabs, so the count and the rows agree.
export function useNeedsYouTasks(projectId: string | undefined, enabled: boolean, state: Pick<TaskListState, 'q' | 'agent' | 'sort' | 'order'>) {
  const pending = useInboxPending()
  const activeQuery = (page: number): TaskListQuery => ({ ...(projectId ? { projectId } : {}), status: ACTIVE, sort: 'updated', order: 'desc', page, pageSize: PAGE_SIZE })
  const first = useTaskList(activeQuery(1), enabled)
  const pageCount = first.data ? Math.max(1, Math.ceil(first.data.total / PAGE_SIZE)) : 1
  const rest = useQueries({
    queries: Array.from({ length: pageCount - 1 }, (_, index) => {
      const query = activeQuery(index + 2)
      return {
        queryKey: taskKeys.list(query),
        queryFn: ({ signal }: { signal: AbortSignal }) => call(api.GET('/tasks', { signal, params: { query } })),
        enabled,
      }
    }),
  })
  const activeTasks = [...(first.data?.tasks ?? []), ...rest.flatMap((page) => page.data?.tasks ?? [])]
  const nodes = activeTasks.flatMap((task) => currentNodesOf(task).map((node) => ({ taskId: task.id, nodeRunId: node.nodeRunId })))
  const approvals = useQueries({
    queries: nodes.map((node) => ({
      queryKey: taskNodePermissionKeys.node(node.taskId, node.nodeRunId),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        call(api.GET('/tasks/{taskId}/nodes/{nodeRunId}/permission-requests', { signal, params: { path: node } })),
      enabled,
      retry: false,
      refetchInterval: APPROVALS_POLL_MS,
    })),
  })
  const asking = (pending.data?.byTask ?? []).filter((row) => row.questions > 0 && (!projectId || row.projectId === projectId)).map((row) => row.taskId)
  const approving = nodes.filter((_, index) => approvals[index]?.data?.requests.some((request) => request.state === 'pending')).map((node) => node.taskId)
  const ids = [...new Set([...asking, ...approving])]

  // A task asking a question is usually still active; one that is not (blocked, say) is read on its own.
  const missing = ids.filter((id) => !activeTasks.some((task) => task.id === id))
  const details = useQueries({
    queries: missing.map((id) => ({
      queryKey: taskKeys.detail(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => call(api.GET('/tasks/{taskId}', { signal, params: { path: { taskId: id } } })),
      enabled,
      retry: false,
    })),
  })
  const byId = new Map<string, Task>(activeTasks.map((task) => [task.id, task]))
  for (const detail of details) if (detail.data) byId.set(detail.data.task.id, detail.data.task)
  const tasks = ids
    .flatMap((id) => {
      const task = byId.get(id)
      return task && (!projectId || task.projectId === projectId) && matchesSearch(task, state.q) && matchesAgent(task, state.agent) ? [task] : []
    })
    .sort(compare(state))
  const loading =
    !pending.data ||
    first.isPending ||
    rest.some((query) => query.isPending) ||
    approvals.some((query) => query.isPending) ||
    details.some((query) => query.isPending)
  const error = first.error ?? rest.find((query) => query.error)?.error ?? pending.error ?? null
  return { tasks, count: loading ? undefined : tasks.length, loading, error }
}
