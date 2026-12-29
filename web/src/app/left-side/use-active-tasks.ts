import { useQuery } from '@tanstack/react-query'
import { api, call, type Schemas } from '@/api/client'
import { taskKeys, type TaskListQuery } from '@/api/tasks'
import { config } from '@/config'

// Tasks under way in every project, oldest first, so a new one does not push the others down.
const query: TaskListQuery = { status: ['preparing', 'running', 'waiting', 'blocked'], sort: 'created', order: 'asc', page: 1, pageSize: 100 }

// One read for the whole left side instead of one per project; read again as often as the Agent lists, and at once when a task page
// receives a change (it invalidates every task list).
export function useActiveTasks(enabled = true) {
  return useQuery({
    queryKey: taskKeys.list(query),
    queryFn: ({ signal }) => call(api.GET('/tasks', { signal, params: { query } })),
    refetchInterval: config.agentListPollMs,
    refetchOnWindowFocus: true,
    // The phone's drawer, which is closed most of the time, opens with the tasks it had.
    gcTime: Infinity,
    enabled,
    select: byProject,
  })
}

function byProject(page: Schemas['TaskListPage']) {
  const projects = new Map<string, Schemas['TaskSummary'][]>()
  const byId = new Map<string, Schemas['TaskSummary']>()
  for (const task of page.tasks) {
    byId.set(task.id, task)
    const list = projects.get(task.projectId)
    if (list) list.push(task)
    else projects.set(task.projectId, [task])
  }
  return { projects, byId }
}
