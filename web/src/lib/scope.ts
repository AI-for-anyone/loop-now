import type { Schemas } from '@/api/client'

// The current scope: a project, or the platform (Agents owned by the platform).
export type Scope = { kind: 'project'; project: Schemas['Project'] } | { kind: 'platform' }

// A scope's key: a project ID, or `platform`. Used in query keys. Project IDs are UUIDs, so they never equal `platform`.
export type ScopeKey = string
export const PLATFORM: ScopeKey = 'platform'

export const scopeKey = (scope: Scope): ScopeKey => (scope.kind === 'platform' ? PLATFORM : scope.project.id)

// URLs: projects live under /p/<project name> (the encoded name as one segment), the platform under /platform.
export const projectBase = (name: string) => `/p/${encodeURIComponent(name)}`
export const scopeBase = (scope: Scope) => (scope.kind === 'platform' ? '/platform' : projectBase(scope.project.name))
export const agentsPath = (scope: Scope) => `${scopeBase(scope)}/agents`
export type AgentTab = 'chat' | 'config' | 'folder' | 'inbox' | 'terminal'
export const agentPath = (scope: Scope, agentId: string, tab?: AgentTab) =>
  `${agentsPath(scope)}/${agentId}${tab ? `/${tab}` : ''}`
export type ProjectSettingsTab = 'general' | 'context' | 'credentials' | 'plugins' | 'danger'
export const projectSettingsPath = (project: string | Pick<Schemas['Project'], 'name'>, tab?: ProjectSettingsTab) => {
  const name = typeof project === 'string' ? project : project.name
  return `${projectBase(name)}/settings${tab && tab !== 'general' ? `/${tab}` : ''}`
}
// The Agent runtimes section of global settings (its id is settings-runtimes, SettingsPage), where local ACP commands are edited.
export const runtimeSettingsPath = '/settings/runtimes#settings-runtimes'
// Who writes with AI, in global settings (its id is settings-writing, SettingsPage).
export const writingSettingsPath = '/settings/runtimes#settings-writing'

// Project name parsed from a /p/<projectName>/... path, or null on non-project routes.
export function urlProjectName(pathname: string): string | null {
  const match = /^\/p\/([^/]+)(?:\/|$)/.exec(pathname)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

// The scope the Agent actually lives in; null when its project is not in the list (deleted, or the list has not loaded).
export function agentScope(agent: Pick<Schemas['Agent'], 'scope' | 'projectId'>, projects: Schemas['Project'][]): Scope | null {
  if (agent.scope === 'platform') return { kind: 'platform' }
  const project = projects.find((p) => p.id === agent.projectId)
  return project ? { kind: 'project', project } : null
}

export const sameScope = (a: Scope, b: Scope) => scopeKey(a) === scopeKey(b)

// Default scope for legacy redirects and global "New Agent": the default project (or first project), falling back to platform when
// there are no projects at all.
export function defaultProjectScope(projects: Schemas['Project'][]): Scope {
  const project = projects.find((p) => p.isDefault) ?? projects[0]
  return project ? { kind: 'project', project } : { kind: 'platform' }
}

// IDs of projects renamed in this console. The project list switches to the new name before the URL does, so ProjectScopeRoute uses this
// to only update the URL, without putting up the "renamed elsewhere" sticky note.
export const renamedHere = new Set<string>()

// Scope parameters for the overview, usage and anomalies: give either a project ID or platform=true; giving neither means every project
// that is not deleted plus the platform.
export type ScopeQuery = { projectId?: string; platform?: boolean }
export const scopeQueryKey = (query: ScopeQuery) => query.projectId ?? (query.platform ? PLATFORM : 'all')
