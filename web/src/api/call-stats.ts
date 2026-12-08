import { useQuery } from '@tanstack/react-query'
import { api, call } from './client'

// The model call figures of a conversation (the latest reply's calls and the conversation's totals), for the line under the
// message box. A kept call is pushed live (run.call on the Agent's stream, task.node.call.updated on the task's), and the
// figures are read again then; they also refresh when the reply ends.
export const callStatsKeys = {
  agent: (agentId: string) => ['callStats', 'agent', agentId] as const,
  node: (taskId: string, nodeRunId: string) => ['callStats', 'node', taskId, nodeRunId] as const,
  task: (taskId: string) => ['callStats', 'node', taskId] as const,
}

export function useAgentCallStats(agentId: string, enabled = true) {
  return useQuery({
    queryKey: callStatsKeys.agent(agentId),
    queryFn: () => call(api.GET('/agents/{agentId}/call-stats', { params: { path: { agentId } } })),
    enabled,
  })
}

export function useNodeCallStats(taskId: string, nodeRunId: string | null, enabled = true) {
  return useQuery({
    queryKey: callStatsKeys.node(taskId, nodeRunId ?? ''),
    queryFn: () => call(api.GET('/tasks/{taskId}/nodes/{nodeRunId}/call-stats', { params: { path: { taskId, nodeRunId: nodeRunId! } } })),
    enabled: enabled && nodeRunId !== null && nodeRunId !== '',
  })
}
