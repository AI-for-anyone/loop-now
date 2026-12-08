import { useQueries } from '@tanstack/react-query'
import { api, call, type Schemas } from '@/api/client'
import { useInboxPending } from '@/api/console-inbox'
import { taskNodePermissionKeys } from '@/api/permissions'
import { taskKeys, useTaskList } from '@/api/tasks'
import { currentNodesOf } from './workflow-steps'

type Task = Schemas['TaskSummary']

const ACTIVE: Schemas['TaskStatus'][] = ['preparing', 'running', 'waiting']
// How often a step's waiting approvals are read again while the list is open (the project's task events do not carry them).
const APPROVALS_POLL_MS = 10_000

// The tasks that wait for the person now (the phone task list's Needs you): a step asked them a question that is still open, or a
// step's turn waits for their approval. A task that only sleeps until a time is not one of them. projectId limits it to one project.
export function useNeedsYouTasks(projectId: string | undefined, enabled: boolean) {
  const pending = useInboxPending()
  const active = useTaskList({ ...(projectId ? { projectId } : {}), status: ACTIVE, sort: 'updated', order: 'desc', page: 1, pageSize: 100 }, enabled)
  const activeTasks = active.data?.tasks ?? []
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
  const tasks = ids.flatMap((id) => {
    const task = byId.get(id)
    return task && (!projectId || task.projectId === projectId) ? [task] : []
  })
  tasks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const loading = !pending.data || active.isPending || approvals.some((query) => query.isPending) || details.some((query) => query.isPending)
  return { tasks, count: loading ? undefined : tasks.length, loading, error: active.error ?? pending.error ?? null }
}
