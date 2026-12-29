import { useContext, useEffect, useState } from 'react'
import { Link, Navigate, Outlet, useLocation, useNavigate, useParams, type Location } from 'react-router'
import { Button } from '@/components/ui/button'
import { useAgent, useProjects } from '@/api/queries'
import { AgentsPlaceholder } from '@/features/agents/AgentsPage'
import { t } from '@/i18n'
import { isNotFound } from '@/lib/errors'
import { agentPath, agentScope, agentsPath, defaultProjectScope, projectBase, renamedHere, type Scope } from '@/lib/scope'
import { ScopeContext } from './scope-context'

// Replace the project name in the URL with the new name, keeping the rest of the path, the query parameters and the hash unchanged.
function withProjectName(location: Location, name: string) {
  const rest = location.pathname.split('/').slice(3)
  return `${projectBase(name)}${rest.length ? `/${rest.join('/')}` : ''}${location.search}${location.hash}`
}

// The notice that replaces the content when the project can't be found or was deleted.
function ScopeNotice({ kind, name, defaultProject }: { kind: 'missing' | 'deleted'; name: string; defaultProject: string | null }) {
  return (
    <div role="alert" className="flex h-full min-h-80 flex-col items-center justify-center gap-3.5 overflow-y-auto p-6 text-center">
      {kind === 'deleted' && (
        <span
          aria-hidden="true"
          className="rounded-stamp border border-red/35 bg-tint-red px-3.5 py-1 text-[14px] font-semibold text-red-text"
        >
          {t.projects.deleted.stamp}
        </span>
      )}
      <p className="riso-misreg font-display-cn text-[28px] leading-[1.2] font-semibold text-ink">
        {kind === 'missing' ? t.projects.notFound.title(name) : t.projects.deleted.title(name)}
      </p>
      <p className="text-[15px] text-ink-700">{kind === 'missing' ? t.projects.notFound.body : t.projects.deleted.body}</p>
      {defaultProject && (
        <Button asChild size="lg" className="h-11 px-6 text-[15px]">
          <Link to={projectBase(defaultProject)}>{t.projects.toDefault}</Link>
        </Button>
      )}
    </div>
  )
}

// The banner shown when the project is renamed elsewhere while you are on it; it stays until dismissed or you leave this project.
function RenamedNote({ from, to, onDismiss }: { from: string; to: string; onDismiss: () => void }) {
  return (
    <div
      role="status"
      className="mx-4 mt-4 flex max-w-[820px] shrink-0 flex-wrap items-center gap-x-[18px] gap-y-2.5 rounded-card border border-hairline-strong bg-surface-subtle py-3 pr-4 pl-4 sm:mx-[30px]"
    >
      <span className="flex-[1_1_420px] text-[15px] font-medium">{t.projects.renamed(from, to)}</span>
      <Button variant="ink" size="sm" onClick={onDismiss}>
        {t.projects.renamedDismiss}
      </Button>
    </div>
  )
}

// /p/:projectName/...: resolve the name exactly against the project list (case-sensitive); "not found" isn't decided until the
// list has finished loading. Follows renames by ID while open.
export function ProjectScopeRoute() {
  const { projectName = '' } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const projects = useProjects()
  const [resolvedId, setResolvedId] = useState<string | null>(null)
  // A dismissed note is kept, closed: the address may still be the old one, and the same rename must not bring the note back.
  const [note, setNote] = useState<{ id: string; from: string; to: string; dismissed?: boolean } | null>(null)
  const list = projects.data?.projects
  const project = list?.find((p) => p.name === projectName)
  if (project && project.id !== resolvedId) setResolvedId(project.id)
  const followed = !project && resolvedId ? list?.find((p) => p.id === resolvedId) : undefined
  if (followed && !renamedHere.has(followed.id) && note?.to !== followed.name) setNote({ id: followed.id, from: projectName, to: followed.name })
  const current = project ?? followed
  if (note && current && note.id !== current.id) setNote(null)

  useEffect(() => {
    if (!followed) return
    renamedHere.delete(followed.id)
    void navigate(withProjectName(location, followed.name), { replace: true })
  }, [followed, location, navigate])

  if (!list) return <AgentsPlaceholder error={projects.error} />
  const defaultProject = list.find((p) => p.isDefault) ?? list[0]
  if (!current) return <ScopeNotice kind={resolvedId ? 'deleted' : 'missing'} name={projectName} defaultProject={defaultProject?.name ?? null} />

  return (
    <ScopeContext.Provider value={{ kind: 'project', project: current }}>
      <div className="flex h-full min-h-0 flex-col">
        {note && !note.dismissed && <RenamedNote from={note.from} to={note.to} onDismiss={() => setNote({ ...note, dismissed: true })} />}
        <div className="min-h-0 flex-1">
          <Outlet />
        </div>
      </div>
    </ScopeContext.Provider>
  )
}

const platformScope: Scope = { kind: 'platform' }

// /platform/...: Agents owned by the platform; they share the Agents pages with projects.
export function PlatformScopeRoute() {
  return (
    <ScopeContext.Provider value={platformScope}>
      <Outlet />
    </ScopeContext.Provider>
  )
}

// Legacy URL /agents: redirect to the default project's Agents page (or platform Agents when no projects exist).
export function LegacyAgentsRedirect() {
  const location = useLocation()
  const projects = useProjects()
  const scope = projects.data ? defaultProjectScope(projects.data.projects) : null
  if (!scope) return <AgentsPlaceholder error={projects.error} />
  return <Navigate replace to={`${agentsPath(scope)}${location.search}${location.hash}`} />
}

// Legacy URL /agents/:agentId/...: load the Agent and redirect to the URL where it actually lives, keeping tab, query and hash.
// When the Agent does not exist, open the same path in the default project so the detail page explains it does not exist.
export function LegacyAgentRedirect() {
  const { agentId = '', '*': rest = '' } = useParams()
  const location = useLocation()
  const projects = useProjects()
  const agent = useAgent(agentId)
  const list = projects.data?.projects
  const target = list && agent.data ? agentScope(agent.data, list) : null
  const fallback = list && isNotFound(agent.error) ? defaultProjectScope(list) : null
  const scope = target ?? fallback
  if (!scope) return <AgentsPlaceholder error={projects.error ?? (isNotFound(agent.error) ? null : agent.error)} />
  return <Navigate replace to={`${agentsPath(scope)}/${agentId}${rest ? `/${rest}` : ''}${location.search}${location.hash}`} />
}

// /platform goes to the platform Agents page; /.../agents/<Agent ID> goes to its conversation.
export function ScopeIndexRedirect() {
  const scope = useContext(ScopeContext)
  return scope ? <Navigate replace to={agentsPath(scope)} /> : null
}

export function AgentIndexRedirect() {
  const scope = useContext(ScopeContext)
  const { agentId = '' } = useParams()
  const location = useLocation()
  return scope ? <Navigate replace to={`${agentPath(scope, agentId, 'chat')}${location.search}${location.hash}`} /> : null
}
