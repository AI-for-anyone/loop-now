import { skipToken, useQueries, useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { Schemas } from '@/api/client'
import { keys } from '@/api/queries'
import { PLATFORM } from '@/lib/scope'

type AgentOverview = Schemas['AgentOverview']

// The overview's rows in the sidebar's order: project by project in the projects' order, platform Agents last, each list's Agents in
// its order. The server's snapshot comes in that order already; this keeps an open overview in step when the order changes later, here
// or in another console (the sidebar's lists are polled). projectIds and lists are what is known of those lists; a project or an Agent
// they do not have yet keeps its place from the snapshot after the ones they have.
export function sidebarOrder(
  agents: readonly AgentOverview[],
  projectIds: readonly string[] | undefined,
  lists: ReadonlyMap<string, readonly string[]>,
): AgentOverview[] {
  const projectPlace = new Map((projectIds ?? []).map((id, index) => [id, index]))
  const agentPlace = new Map<string, number>()
  for (const ids of lists.values()) ids.forEach((id, index) => agentPlace.set(id, index))
  const unknown = agents.length
  return agents
    .map((agent, index) => ({
      agent,
      group: agent.projectId === null ? Number.MAX_SAFE_INTEGER : (projectPlace.get(agent.projectId) ?? unknown + index),
      place: agentPlace.get(agent.agentId) ?? unknown + index,
    }))
    .sort((a, b) => a.group - b.group || a.place - b.place)
    .map(({ agent }) => agent)
}

// sidebarOrder with the lists the console already holds: reading them here sends no request.
export function useSidebarOrder(agents: readonly AgentOverview[]): AgentOverview[] {
  const projects = useQuery<{ projects: Schemas['Project'][] }>({ queryKey: keys.projects, queryFn: skipToken }).data?.projects
  const scopes = useMemo(() => [...new Set(agents.map((agent) => agent.projectId ?? PLATFORM))], [agents])
  const results = useQueries({ queries: scopes.map((scope) => ({ queryKey: keys.scopeAgents(scope), queryFn: skipToken })) })
  // The lists as text, so the order is worked out again only when one of them changes.
  const listed = results.map((result) => (result.data as Schemas['AgentList'] | undefined)?.agents.map((agent) => agent.id).join(' ') ?? '').join('\n')
  return useMemo(() => {
    const lists = new Map<string, readonly string[]>()
    listed.split('\n').forEach((ids, index) => {
      if (ids !== '') lists.set(scopes[index], ids.split(' '))
    })
    return sidebarOrder(agents, projects?.map((project) => project.id), lists)
  }, [agents, projects, scopes, listed])
}
