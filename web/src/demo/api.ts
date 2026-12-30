import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { sample } from './i18n'
import { answerPermission, pendingRequest, sendMessage, stopRun } from './runs'
import {
  agentListItem,
  agentOverview,
  agents,
  agentStatus,
  context,
  DEMO_VERSION,
  ids,
  now,
  pendingQuestions,
  project,
  queueItems,
  taskMessages,
  taskRuns,
  tasks,
  usageRows,
} from './world'

// The demo's API: answers the console's requests from the sample world (world.ts), in the page. The console reads what it
// needs to show the computer, the project, both Agents, their conversations, the task and the settings; sending a message
// and answering builder's approval work (runs.ts). Any other change is refused with a note that this is a demo, and any
// address the demo does not know gets the server's "no such endpoint" answer.

export interface DemoRequest {
  method: string
  path: string
  query: URLSearchParams
  params: Record<string, string>
  body: unknown
}

type Handler = (request: DemoRequest) => Response

function json(body: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Loop-Now-Version': DEMO_VERSION },
  })
}

function error(status: number, code: Schemas['ErrorCode'], message: string, details?: Schemas['Error']['error']['details']): Response {
  return json({ error: { code, message, ...(details ? { details } : {}) } } satisfies Schemas['Error'], status)
}

const notFound = () => error(404, 'not_found', 'Not found')
const noCallStats: Schemas['CallStats'] = { runId: null, calls: [], reportedCalls: null, lastContextCall: null, compaction: null, totals: { replies: 0, calls: 0, durationMs: null, context: null, cacheRead: null } }
const demoOnly = () => error(403, 'forbidden', `${t.app.demo.label}: ${t.app.demo.body}`)

const emptyTaskCounts = { preparing: 0, running: 0, waiting: 0, blocked: 0 }
const runtimeId = '00000000-0000-7000-8000-000000000000'
const checkedAt = now()

function agentOf(request: DemoRequest) {
  return agents.get(request.params.agentId) ?? null
}

function taskSummaries(): Schemas['TaskSummary'][] {
  return [...tasks.values()].map((detail) => detail.task)
}

function taskPage(query: URLSearchParams): Schemas['TaskListPage'] {
  const projectId = query.get('projectId')
  const agentId = query.get('agentId')
  const q = (query.get('q') ?? '').trim().toLowerCase()
  const number = /^#?(\d+)$/.exec(q)?.[1]
  const statuses = query.getAll('status')
  const matched = taskSummaries().filter(
    (task) =>
      (!projectId || task.projectId === projectId) &&
      (!agentId || task.currentAgentId === agentId || task.currentNodes.some((current) => current.agentId === agentId)) &&
      (!q || task.title.toLowerCase().includes(q) || (task.branch ?? '').toLowerCase().includes(q) || (number !== undefined && task.number === Number(number))),
  )
  const counts: Schemas['TaskStatusCounts'] = { preparing: 0, running: 0, waiting: 0, blocked: 0, completed: 0, cancelled: 0 }
  for (const task of matched) counts[task.status]++
  const listed = statuses.length ? matched.filter((task) => statuses.includes(task.status)) : matched
  const direction = query.get('order') === 'asc' ? 1 : -1
  const sort = query.get('sort') ?? 'updated'
  const key = (task: Schemas['TaskSummary']) => (sort === 'created' ? task.createdAt : sort === 'number' ? String(task.number).padStart(9, '0') : task.updatedAt)
  listed.sort((a, b) => direction * key(a).localeCompare(key(b)))
  const page = Number(query.get('page') ?? 1)
  const pageSize = Number(query.get('pageSize') ?? 50)
  return { tasks: listed.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: listed.length, counts }
}

function activeCounts(projectId: string | null): Schemas['TaskCounts'] {
  const counts = { ...emptyTaskCounts }
  for (const task of taskSummaries()) {
    if (projectId && task.projectId !== projectId) continue
    if (task.status in counts) counts[task.status as keyof typeof counts]++
  }
  return counts
}

// Claude Code's models: the names that follow the newest version, and versions that stay.
const claudeModel = (id: string, name: string): Schemas['Model'] => ({ id, name, reasoning: true, contextWindow: 1_000_000, maxTokens: 64_000, input: ['text', 'image'] })
const claudeLatest = (id: string, name: string, version: string): Schemas['Model'] => ({
  ...claudeModel(id, `${name} (latest)`),
  followsLatest: { now: { id: `claude-${id}-${version.replace('.', '-')}`, name: `${name} ${version}` } },
})

// The model providers of the two sample Agents, with the runtime that runs each and its models.
const providers: { id: string; runtime: Schemas['AgentRuntime']; models: Schemas['Model'][] }[] = [
  {
    id: 'claude-code',
    runtime: 'claude-code',
    models: [
      claudeLatest('fable', 'Claude Fable', '5.2'),
      claudeLatest('opus', 'Claude Opus', '5.6'),
      claudeLatest('sonnet', 'Claude Sonnet', '5.6'),
      claudeLatest('haiku', 'Claude Haiku', '5.5'),
      claudeModel('claude-fable-5-2', 'Claude Fable 5.2'),
      claudeModel('claude-opus-5-6', 'Claude Opus 5.6'),
      claudeModel('claude-opus-5-5', 'Claude Opus 5.5'),
      claudeModel('claude-sonnet-5-6', 'Claude Sonnet 5.6'),
      claudeModel('claude-sonnet-5-5', 'Claude Sonnet 5.5'),
      claudeModel('claude-haiku-5-5', 'Claude Haiku 5.5'),
    ],
  },
  { id: 'codex-cli', runtime: 'codex', models: [{ id: 'gpt-5.5-codex', name: 'GPT-5.5-Codex', reasoning: true, contextWindow: 400_000, maxTokens: 128_000, input: ['text', 'image'] }] },
]

const capabilities = { realHome: true, nativeCommands: true, stopEndsBackgroundTasks: false, permissionModes: ['supervised', 'accept_edits', 'auto', 'full'] as Schemas['PermissionMode'][], permissionAsksByOwnRules: false, workingDirectory: true, localConfig: true, chrome: true }

const runtimeDefinitions: Schemas['RuntimeDefinitionList'] = {
  runtimes: [
    { id: 'pi', name: 'Pi', providers: [], isDefault: true, capabilities: { ...capabilities, realHome: false }, minVersion: null, setup: null, acpCommandId: null },
    { id: 'claude-code', name: 'Claude Code', providers: ['claude-code'], isDefault: false, capabilities, minVersion: null, setup: null, acpCommandId: null },
    { id: 'codex', name: 'Codex', providers: ['codex-cli'], isDefault: false, capabilities: { ...capabilities, realHome: false }, minVersion: null, setup: null, acpCommandId: null },
  ],
}

function runtimeStatus(id: string, version: string): Schemas['RuntimeStatus'] {
  return { id, available: true, version, binaryPath: null, unavailableReason: null, login: { state: 'logged_in', authMethod: null, subscriptionType: null }, checkedAt }
}

// GET /stats: the last 24 hours, hour by hour, with nothing counted (the demo keeps no history).
function emptyStats(): Schemas['StatsReport'] {
  const to = new Date()
  to.setMinutes(0, 0, 0)
  to.setHours(to.getHours() + 1)
  const from = new Date(to.getTime() - 24 * 3_600_000)
  const buckets = Array.from({ length: 24 }, (_, index) => new Date(from.getTime() + index * 3_600_000).toISOString())
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
  const noOrigin = { console: 0, inboxReminder: 0, sleepWake: 0, task: 0, other: 0 }
  const noOutcome = { completed: 0, interrupted: 0, failed: 0 }
  const blank = buckets.map(() => 0)
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    bucket: 'hour',
    buckets,
    tokens: { totals: zero, cacheHitRate: null, byModel: [], series: blank },
    byOrigin: { totals: noOrigin, unrequestedShare: null, series: buckets.map(() => noOrigin) },
    wakes: [],
    context: { avgInputPerCall: null, compactions: 0, series: buckets.map(() => null), agents: [] },
    questions: { asked: 0, answered: 0, avgAnswerSeconds: null, maxAnswerSeconds: null, series: blank, pending: [] },
    wait: { p50: null, p90: null, durationP50: null, series: buckets.map(() => ({ p50: null, p90: null })) },
    outcomes: { totals: noOutcome, series: buckets.map(() => noOutcome), reasons: [] },
    agents: [],
    tools: { byName: [], callsPerRunAvg: null, callsPerRunMax: null },
    process: { modelRetries: 0, piExits: 0, piColdStarts: 0, piColdStartAvgMs: null },
    concurrency: Array.from({ length: 24 }, () => null),
  }
}

const folder = (path: string) => ({ path, realPath: path })
const noEntries = (request: DemoRequest) => ({ path: request.query.get('path') ?? '', entries: [], nextCursor: null })

// The monsters chosen in the demo. Pictures are refused like any other change: the page has nowhere to serve them from.
const avatars = new Map<string, Schemas['AgentAvatar']>()

const put: [string, Handler][] = [
  ['/agents/:agentId/avatar', (r) => {
    if (!agentOf(r)) return notFound()
    const { agentId } = r.params
    const avatar: Schemas['AgentAvatar'] = { agentId, face: (r.body as Schemas['AgentAvatarInput']).face, picture: null }
    if (avatar.face) avatars.set(agentId, avatar)
    else avatars.delete(agentId)
    return json(avatar)
  }],
]

const get: [string, Handler][] = [
  ['/context', () => json(context)],
  ['/health', () => json({ ok: true, database: { ok: true, error: null, walBytes: { data: 0, events: 0 }, walWarning: false } })],
  ['/computer', () => json({ name: sample.computerName, defaultName: sample.computerName, custom: false } satisfies Schemas['Computer'])],
  ['/agent-avatars', () => json({ avatars: [...avatars.values()] } satisfies Schemas['AgentAvatarList'])],
  ['/drawings', () => json({ drawings: [] })],
  ['/projects', () => json({ projects: [project] })],
  ['/projects/:projectId', (r) => (r.params.projectId === ids.project ? json(project) : notFound())],
  ['/projects/:projectId/agents', (r) => json({ agents: r.params.projectId === ids.project ? [...agents.values()].map(agentListItem) : [] })],
  ['/platform/agents', () => json({ agents: [] })],
  ['/projects/:projectId/prompt', () => json({ prompt: '', promptVersion: 1 })],
  ['/projects/:projectId/tasks', (r) => json({ tasks: taskSummaries().filter((task) => task.projectId === r.params.projectId), nextCursor: null })],
  ['/projects/:projectId/tasks/counts', (r) => json(activeCounts(r.params.projectId))],
  ['/projects/:projectId/local-directories', () => json({ revision: 0, directories: [] })],
  ['/projects/:projectId/plugins', () => json({ plugins: [] })],
  ['/projects/:projectId/cli-auth/operations', () => json({ operations: [] })],
  ['/projects/:projectId/credential-accounts', (r) => json({ projectId: r.params.projectId, credentialsRevision: 1, accounts: [] })],
  ['/projects/:projectId/context-folder/entries', (r) => json(noEntries(r))],
  ['/context-folder/entries', (r) => json(noEntries(r))],
  ['/projects/:projectId/context-folder', () => json(folder('~/Loop Now/context/project'))],
  ['/context-folder', () => json(folder('~/Loop Now/context/global'))],
  ['/agents/:agentId', (r) => {
    const state = agentOf(r)
    return state ? json({ ...state.agent, busy: state.current !== null }) : notFound()
  }],
  ['/agents/:agentId/status', (r) => {
    const state = agentOf(r)
    return state ? json(agentStatus(state)) : notFound()
  }],
  ['/agents/:agentId/messages', (r) => {
    const state = agentOf(r)
    if (!state) return notFound()
    const turns = new Set(state.messages.filter((message) => message.run.status !== 'queued').map((message) => message.run.id))
    return json({ messages: state.messages, hasMore: false, hasMoreAfter: false, turnsBefore: 0, turnsTotal: turns.size } satisfies Schemas['MessagePage'])
  }],
  ['/agents/:agentId/queue', (r) => {
    const state = agentOf(r)
    return state ? json({ agentId: state.agent.id, items: queueItems(state) }) : notFound()
  }],
  ['/agents/:agentId/commands', (r) => json({ runtime: agentOf(r)?.agent.runtime ?? 'pi', capturedAt: null, commands: [] })],
  ['/agents/:agentId/permission-requests', (r) => json({ requests: agentOf(r)?.permissionRequests ?? [] })],
  ['/agents/:agentId/console-messages', () => json({ messages: [], nextCursor: null })],
  ['/agents/:agentId/inbox', () => json({ messages: [], nextCursor: null } satisfies Schemas['InboxMessagePage'])],
  ['/agents/:agentId/folder', (r) => json(folder(`~/Loop Now/agents/${agentOf(r)?.agent.name ?? 'agent'}`))],
  ['/agents/:agentId/folder/entries', (r) => json(noEntries(r))],
  ['/agents/:agentId/folder/git-pulls', () => json({ pulls: [] })],
  ['/agents/:agentId/local-directories', () => json({ revision: 0, directories: [], projectId: ids.project, inherited: [] })],
  ['/agents/:agentId/skills', () => json({ skills: [] })],
  ['/agents/:agentId/runs/:runId/timeline', (r) => {
    const state = agentOf(r)
    const run = state?.current?.id === r.params.runId ? state.current : state?.messages.find((message) => message.run.id === r.params.runId)?.run
    if (!run) return notFound()
    return json({ run, entries: [], usage: run.usage, calls: [] } satisfies Schemas['RunTimeline'])
  }],
  // The sample world keeps no model call figures: the line under the message box shows —.
  ['/agents/:agentId/call-stats', () => json(noCallStats)],
  ['/tasks', (r) => json(taskPage(r.query))],
  ['/tasks/:taskId', (r) => {
    const detail = tasks.get(r.params.taskId)
    return detail ? json(detail) : notFound()
  }],
  ['/tasks/:taskId/nodes/:nodeRunId/messages', (r) => json({ messages: taskMessages.get(r.params.nodeRunId) ?? [], nextCursor: null } satisfies Schemas['TaskMessagePage'])],
  ['/tasks/:taskId/nodes/:nodeRunId/inbox-messages', () => json({ items: [], nextCursor: null })],
  ['/tasks/:taskId/nodes/:nodeRunId/permission-requests', (r) => json({ taskId: r.params.taskId, nodeRunId: r.params.nodeRunId, runtimeId, requests: [] })],
  ['/tasks/:taskId/nodes/:nodeRunId/background-tasks', (r) => json({ taskId: r.params.taskId, nodeRunId: r.params.nodeRunId, runtimeId, tasks: [] })],
  ['/tasks/:taskId/nodes/:nodeRunId/call-stats', () => json(noCallStats)],
  ['/tasks/:taskId/nodes/:nodeRunId/queue', (r) => json({ taskId: r.params.taskId, nodeRunId: r.params.nodeRunId, runtimeId, items: [] })],
  ['/tasks/:taskId/nodes/:nodeRunId/folder', (r) => json(folder(`~/Loop Now/tasks/${r.params.taskId}/nodes/${r.params.nodeRunId}`))],
  ['/tasks/:taskId/nodes/:nodeRunId/message-capability', (r) => {
    const node = tasks.get(r.params.taskId)?.nodes.find((item) => item.id === r.params.nodeRunId)
    if (!node) return notFound()
    return json({ taskId: r.params.taskId, nodeRunId: node.id, agentId: node.agentId, runtimeId: node.runtimeId, canSend: false, reason: t.app.demo.body, handlingHint: null } satisfies Schemas['TaskNodeMessageCapability'])
  }],
  ['/tasks/:taskId/nodes/:nodeRunId/runs/:runId/timeline', (r) => {
    const node = tasks.get(r.params.taskId)?.nodes.find((item) => item.id === r.params.nodeRunId)
    const run = taskRuns.get(r.params.runId)
    if (!node || !run || !node.runIds.includes(run.id)) return notFound()
    return json({
      taskId: node.taskId,
      nodeRunId: node.id,
      agentId: node.agentId,
      runtimeId: node.runtimeId,
      run: { id: run.id, origin: 'task_node', executionMode: 'task_node', status: run.status, queuedAt: run.queuedAt, startedAt: run.startedAt, endedAt: run.endedAt, errorCode: null, errorMessage: null, usageReported: run.usageReported },
      entries: [],
      usage: run.usage,
      nextCursor: null,
      calls: [],
    } satisfies Schemas['TaskNodeRunTimeline'])
  }],
  // The console asks whether a file named in a reply exists, to link it: the demo's folders are empty.
  ['/agents/:agentId/folder/raw/*', () => notFound()],
  ['/tasks/:taskId/nodes/:nodeRunId/folder/raw/*', () => notFound()],
  ['/tasks/:taskId/nodes/:nodeRunId/workspace', () => notFound()],
  ['/tasks/:taskId/nodes/:nodeRunId/workspace/raw/*', () => notFound()],
  ['/projects/:projectId/context-folder/raw/*', () => notFound()],
  ['/context-folder/raw/*', () => notFound()],
  ['/inbox/pending', () => json(pendingQuestions())],
  ['/usage', () => json({ from: null, to: null, rows: usageRows() })],
  ['/anomalies', () => json({ items: [], total: 0, nextCursor: null })],
  ['/runtimes', () => json({ runtimes: [runtimeStatus('pi', '1.6.0'), runtimeStatus('claude-code', '2.1.0'), runtimeStatus('codex', '0.170.0')] })],
  [
    '/runtime-quotas',
    () =>
      json({
        quotas: [
          {
            runtime: 'claude-code',
            reading: false,
            reason: null,
            readAt: new Date(Date.now() - 2 * 60_000).toISOString(),
            windows: [
              { period: 'week', scope: null, detail: null, remainingPercent: 68, resetsAt: new Date(Date.now() + 3 * 86_400_000).toISOString() },
              { period: 'five_hours', scope: null, detail: null, remainingPercent: 85, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString() },
            ],
          },
          {
            runtime: 'codex',
            reading: false,
            reason: null,
            readAt: new Date(Date.now() - 2 * 60_000).toISOString(),
            windows: [
              { period: 'week', scope: null, detail: null, remainingPercent: 82, resetsAt: new Date(Date.now() + 4 * 86_400_000).toISOString() },
              { period: 'five_hours', scope: null, detail: null, remainingPercent: 94, resetsAt: new Date(Date.now() + 3 * 3_600_000).toISOString() },
            ],
          },
        ],
      } satisfies Schemas['RuntimeQuotaList']),
  ],
  ['/runtime-definitions', () => json(runtimeDefinitions)],
  ['/model-providers', () => json({ providers: providers.map(({ id, runtime, models }) => ({ id, name: null, runtime, modelCount: models.length })) })],
  ['/model-providers/:providerId/models', (r) => json({ providerId: r.params.providerId, models: providers.find((provider) => provider.id === r.params.providerId)?.models ?? [] } satisfies Schemas['ModelList'])],
  ['/stats', () => json(emptyStats())],
  ['/cli-templates', () => json({ templates: [] })],
  ['/acp-commands', () => json({ commands: [] })],
  ['/plugins', () => json({ plugins: [] })],
  ['/skills', () => json({ skills: [] })],
  ['/external-identities', () => json({ identities: [] })],
  ['/permission-settings', () => json({ defaultMode: 'supervised' })],
  ['/local-mode-settings', () => json({ directories: true, git: true, cli: true, logins: false })],
  ['/text-generation-settings', () => json({ selection: null, writer: null })],
  ['/notification-settings', () => json({ enabled: true })],
  // Loop Now's Chrome extension: not connected (the account menu reads it while open).
  ['/browser', () => json({ extension: { connected: false, version: null, bundledVersion: DEMO_VERSION, source: null, chrome: null, connectedAt: null }, storeUrl: null, nativeHost: { installed: false, browsers: [] }, folder: null, agents: [], tabs: [], siteGrants: [] } satisfies Schemas['BrowserState'])],
  ['/relay/hosts', () => json({ hosts: [] })],
  ['/relay/open-link', () => json({ url: null })],
  ['/remote-access', () => json({ enabled: false, port: null, state: 'off', url: null, error: null })],
  ['/relay-account', () => json({ relayUrl: '', signedIn: false, accountId: null, account: null, signedInAt: null, signIn: null, error: null })],
  ['/tunnel', () => json({ enabled: false, state: 'off', hostname: null, url: null, error: null, errorCode: null, retryAt: null, download: null, cloudflared: null })],
  ['/devices', () => json({ devices: [] })],
  ['/terminal-access', () => json({ allowed: false, reason: 'off' })],
  ['/terminal-settings', () => json({ enabled: false, source: null, unavailable: null, confirmation: 'desktop' })],
  ['/terminal-usage', () => json({ events: [] })],
  ['/terminals', () => error(403, 'terminal_unavailable', 'The terminal is off.', { reason: 'off' } as unknown as Schemas['Error']['error']['details'])],
]

const post: [string, Handler][] = [
  ['/agents/:agentId/seen', (r) => (agentOf(r) ? json(null, 204) : notFound())],
  ['/agents/:agentId/messages', (r) => {
    const state = agentOf(r)
    if (!state) return notFound()
    const body = (r.body ?? {}) as Partial<Schemas['SendMessageInput']>
    const text = typeof body.text === 'string' ? body.text : ''
    if (!text.trim()) return demoOnly()
    return json(sendMessage(state, text), 201)
  }],
  ['/agents/:agentId/runs/:runId/stop', (r) => {
    const state = agentOf(r)
    const run = state ? stopRun(state, r.params.runId) : null
    if (!state || !run) return error(409, 'run_not_active', 'The reply has ended.', { runId: r.params.runId, status: 'completed' })
    return json({ actionId: (r.body as { actionId?: string } | null)?.actionId ?? '', agentId: state.agent.id, operation: 'stop_run', status: 'accepted', item: null, run, queue: queueItems(state) } satisfies Schemas['AgentQueueActionReceipt'])
  }],
  ['/permission-requests/:permissionRequestId/answer', (r) => {
    if (!pendingRequest(r.params.permissionRequestId)) return error(409, 'permission_request_answered', 'Already answered.')
    const answered = answerPermission(r.params.permissionRequestId, (r.body ?? { decision: 'approve' }) as Schemas['PermissionAnswer'])
    return answered ? json(answered) : notFound()
  }],
]

// "/a/:b/c/*" → a matcher that gives {b: "…", rest: "…"}.
function compile(pattern: string) {
  const names: string[] = []
  const source = pattern.replace(/:([A-Za-z]+)|\*/g, (whole: string, name: string | undefined) => {
    names.push(name ?? 'rest')
    return whole === '*' ? '(.+)' : '([^/]+)'
  })
  const regex = new RegExp(`^${source}$`)
  return (path: string): Record<string, string> | null => {
    const match = regex.exec(path)
    if (!match) return null
    return Object.fromEntries(names.map((name, index) => [name, decodeURIComponent(match[index + 1])]))
  }
}

const routes = {
  GET: get.map(([pattern, handler]) => ({ match: compile(pattern), handler })),
  POST: post.map(([pattern, handler]) => ({ match: compile(pattern), handler })),
  PUT: put.map(([pattern, handler]) => ({ match: compile(pattern), handler })),
}

// Answers one request to the API, given its path under the API base (for example /agents/…/messages).
export function handle(method: string, path: string, query: URLSearchParams, body: unknown): Response {
  const verb = method.toUpperCase()
  const table = verb === 'GET' || verb === 'HEAD' ? routes.GET : verb === 'POST' ? routes.POST : verb === 'PUT' ? routes.PUT : []
  for (const route of table) {
    const params = route.match(path)
    if (params) return route.handler({ method: verb, path, query, params, body })
  }
  // While building the demo (vite dev), say which requests it does not answer yet.
  if (import.meta.env.DEV) console.warn(`demo: no answer for ${verb} ${path}`)
  if (verb !== 'GET' && verb !== 'HEAD') return demoOnly()
  return error(404, 'not_found', `No such endpoint: ${verb} ${path}`, { reason: 'unknown_endpoint' })
}

// The snapshot a stream of GET /events starts with.
export function snapshot(stream: string): unknown {
  if (stream === 'overview' || stream === `overview:project:${ids.project}`) return { agents: [...agents.values()].map(agentOverview) }
  if (stream.startsWith('overview:')) return { agents: [] }
  if (stream === 'inbox') return { unreadTotal: 0 }
  // The demo has no drawings: the editor and its fonts are not part of it.
  if (stream === 'drawings') return { drawings: [] }
  if (stream.startsWith('agent:')) {
    const state = agents.get(stream.slice('agent:'.length))
    if (!state) return { status: null, currentText: null, queuedRuns: [], queueItems: [] }
    return { status: agentStatus(state), currentText: state.current ? state.currentText : null, queuedRuns: state.queue.map((item) => item.run), queueItems: queueItems(state) } satisfies Schemas['SseSnapshot']
  }
  if (stream.startsWith('task:')) return { task: tasks.get(stream.slice('task:'.length)) ?? null }
  if (stream.startsWith('project-tasks:')) return { projectId: stream.slice('project-tasks:'.length) }
  return {}
}
