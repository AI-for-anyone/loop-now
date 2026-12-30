import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { apiUrl, context, defaultProject, errorBody, projectsUrl, unknownEndpointBody } from './api'
import { emptyProjectCredentialHandlers } from './project-credentials'
import { commandList } from './commands'
import { runtimeDefinitions, runtimeList, runtimeQuotaList } from './runtimes'
import { automaticSettings } from './text-generation'
import { emptyCallStats } from './call-stats'

// Each test registers its own endpoint handlers with server.use(...). The left sidebar is always present and polls health
// on a timer, and both scope switching and Agent pages read the project list, so by default there is a healthy health
// check and a project list with only the default project; tests that need other results override them with server.use.
export const server = setupServer(
  ...emptyProjectCredentialHandlers,
  http.get(apiUrl('/plugins'), () => HttpResponse.json({ plugins: [] })),
  http.get(apiUrl('/projects/:projectId/plugins'), () => HttpResponse.json({ plugins: [] })),
  // Chat page "/" menu: by default only the 7 built-in platform commands (all
  // available); the Agent hasn't started Pi yet, so there are no Pi commands.
  http.get(apiUrl('/agents/:agentId/commands'), () => HttpResponse.json(commandList())),
  // No Agent has a chosen avatar.
  http.get(apiUrl('/agent-avatars'), () => HttpResponse.json({ avatars: [] })),
  // Runtimes: by default Pi and Claude Code are installed and logged in.
  http.get(apiUrl('/runtimes'), () => HttpResponse.json(runtimeList())),
  // Runtime plan quotas: empty by default; quota tests override with server.use.
  http.get(apiUrl('/runtime-quotas'), () => HttpResponse.json(runtimeQuotaList())),
  // A provider's models: none by default (the message box's runner chip reads those of the Agent's provider); tests that need models
  // register catalogHandlers or their own.
  http.get(apiUrl('/model-providers/:providerId/models'), ({ params }) => HttpResponse.json({ providerId: String(params.providerId), models: [] })),
  // Runtime definitions: Pi (the default) and Claude Code, both CLIs on this computer, as the server defines them.
  http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(runtimeDefinitions())),
  // No local ACP command added.
  http.get(apiUrl('/acp-commands'), () => HttpResponse.json({ commands: [] })),
  http.get(apiUrl('/projects/:projectId/cli-auth/operations'), () => HttpResponse.json({ operations: [] })),
  // The numbered task list: no tasks by default; tests with tasks register taskListHandler (test/tasks).
  http.get(apiUrl('/tasks'), ({ request }) => {
    const params = new URL(request.url).searchParams
    return HttpResponse.json({ tasks: [], page: Number(params.get('page') ?? 1), pageSize: Number(params.get('pageSize') ?? 50), total: 0,
      counts: { preparing: 0, running: 0, waiting: 0, blocked: 0, completed: 0, cancelled: 0 } })
  }),
  // Unrelated historical fixtures do not exercise node Inbox or task timeline.
  // New feature tests override these; no fake normal Run is manufactured.
  http.get(apiUrl('/tasks/:taskId/nodes/:nodeRunId/inbox-messages'), () => HttpResponse.json({ items: [], nextCursor: null })),
  // Permission modes: new Agents on Full access, and no request waiting, for an Agent or a task node. Pages read these on load; an
  // unanswered read fails like a lost connection (see the background tasks below).
  http.get(apiUrl('/permission-settings'), () => HttpResponse.json({ defaultMode: 'full' })),
  http.get(apiUrl('/agents/:agentId/permission-requests'), () => HttpResponse.json({ requests: [] })),
  http.get(apiUrl('/tasks/:taskId/nodes/:nodeRunId/permission-requests'), ({ params }) =>
    HttpResponse.json({ taskId: String(params.taskId), nodeRunId: String(params.nodeRunId), runtimeId: '00000000-0000-7000-8000-000000000000', requests: [] }),
  ),
  // The current node's running background tasks: none by default. Every task page reads them; an unanswered read fails like a lost
  // connection and puts up the “连不上服务端” (Can't reach the server) banner, which other assertions then trip over.
  http.get(apiUrl('/tasks/:taskId/nodes/:nodeRunId/background-tasks'), ({ params }) =>
    HttpResponse.json({ taskId: String(params.taskId), nodeRunId: String(params.nodeRunId), runtimeId: '00000000-0000-7000-8000-000000000000', tasks: [] }),
  ),
  // Model call figures under the message box: none kept by default, for an Agent or a task node.
  http.get(apiUrl('/agents/:agentId/call-stats'), () => HttpResponse.json(emptyCallStats())),
  http.get(apiUrl('/tasks/:taskId/nodes/:nodeRunId/call-stats'), () => HttpResponse.json(emptyCallStats())),
  // Removing a kept worktree: by default nothing is kept, as the server answers before a worktree exists; tests that remove override it.
  http.post(apiUrl('/tasks/:taskId/workspace/remove'), () => HttpResponse.json(errorBody('task_workspace_not_kept'), { status: 409 })),
  // Folders: by default an empty root, a synthetic location, and no Git pull history.
  http.get(apiUrl('/agents/:agentId/folder'), ({ params }) => {
    const path = `/test-work/agents/${String(params.agentId)}/workspace`
    return HttpResponse.json({ path, realPath: path })
  }),
  http.get(apiUrl('/tasks/:taskId/nodes/:nodeRunId/folder'), ({ params }) => {
    const path = `/test-work/tasks/${String(params.taskId)}/nodes/${String(params.nodeRunId)}/workspace`
    return HttpResponse.json({ path, realPath: path })
  }),
  http.get(apiUrl('/agents/:agentId/folder/entries'), ({ request }) => HttpResponse.json({ path: new URL(request.url).searchParams.get('path') ?? '', entries: [], nextCursor: null })),
  http.head(apiUrl('/agents/:agentId/folder/raw/*'), () => new HttpResponse(null, { status: 404 })),
  http.head(apiUrl('/tasks/:taskId/nodes/:nodeRunId/folder/raw/*'), () => new HttpResponse(null, { status: 404 })),
  http.get(apiUrl('/projects/:projectId/context-folder/entries'), ({ request }) => HttpResponse.json({ path: new URL(request.url).searchParams.get('path') ?? '', entries: [], nextCursor: null })),
  http.get(apiUrl('/context-folder/entries'), ({ request }) => HttpResponse.json({ path: new URL(request.url).searchParams.get('path') ?? '', entries: [], nextCursor: null })),
  // Context folders: a synthetic location, empty; a task has no workspace unless a test gives it one.
  http.get(apiUrl('/projects/:projectId/context-folder'), ({ params }) => {
    const path = `/test-context/projects/${String(params.projectId)}`
    return HttpResponse.json({ path, realPath: path })
  }),
  http.get(apiUrl('/context-folder'), () => HttpResponse.json({ path: '/test-context/global', realPath: '/test-context/global' })),
  http.head(apiUrl('/projects/:projectId/context-folder/raw/*'), () => new HttpResponse(null, { status: 404 })),
  http.head(apiUrl('/context-folder/raw/*'), () => new HttpResponse(null, { status: 404 })),
  http.get(apiUrl('/tasks/:taskId/nodes/:nodeRunId/workspace'), () => HttpResponse.json(errorBody('not_found'), { status: 404 })),
  // An Agent a test does not serve is unknown (a task step's reply folder reads its Agent for the working folder), and has no working
  // folder.
  http.get(apiUrl('/agents/:agentId'), () => HttpResponse.json(errorBody('not_found'), { status: 404 })),
  http.get(apiUrl('/agents/:agentId/working-folder'), () => HttpResponse.json(errorBody('not_found'), { status: 404 })),
  http.head(apiUrl('/agents/:agentId/working-folder/raw/*'), () => new HttpResponse(null, { status: 404 })),
  http.head(apiUrl('/tasks/:taskId/nodes/:nodeRunId/workspace/raw/*'), () => new HttpResponse(null, { status: 404 })),
  http.get(apiUrl('/agents/:agentId/folder/git-pulls'), () => HttpResponse.json({ pulls: [] })),
  // Usage: empty by default (ProjectHomePage reads today's usage; overview and stats tests override as needed).
  http.get(apiUrl('/usage'), () => HttpResponse.json({ from: null, to: null, rows: [] })),
  // Running count and task lists per project: empty by default.
  http.get(apiUrl('/projects/:projectId/tasks/counts'), () => HttpResponse.json({ preparing: 0, running: 0, waiting: 0, blocked: 0 })),
  http.get(apiUrl('/projects/:projectId/tasks'), () => HttpResponse.json({ tasks: [], nextCursor: null })),
  // Local mode: by default the first three switches are on and “用本机的登录状态” (Use local logins) is off, and neither projects
  // nor Agents have registered local directories yet (tests that need them override with localModeBackend).
  http.get(apiUrl('/local-mode-settings'), () => HttpResponse.json({ directories: true, git: true, cli: true, logins: false })),
  http.get(apiUrl('/text-generation-settings'), () => HttpResponse.json(automaticSettings())),
  // Remote door, relay account, tunnel, computer name & paired devices: off/signed-out and empty by default (local door tests override as needed).
  http.get(apiUrl('/computer'), () => HttpResponse.json({ name: 'Test Mac', defaultName: 'Test Mac', custom: false })),
  http.get(apiUrl('/notification-settings'), () => HttpResponse.json({ enabled: true })),
  http.get(apiUrl('/relay/hosts'), () => HttpResponse.json({ hosts: [] })),
  http.get(apiUrl('/relay/open-link'), () => HttpResponse.json({ url: null })),
  http.get(apiUrl('/remote-access'), () => HttpResponse.json({ enabled: false, port: null, state: 'off', url: null, error: null })),
  // Loop Now's Chrome extension: not connected, no Agent tabs (the account menu reads it while open).
  http.get(apiUrl('/browser'), () =>
    HttpResponse.json({ extension: { connected: false, version: null, bundledVersion: '0.4.0', source: null, chrome: null }, storeUrl: null, nativeHost: { installed: false, browsers: [] }, folder: null, agents: [], tabs: [], siteGrants: [] }),
  ),
  http.get(apiUrl('/relay-account'), () =>
    HttpResponse.json({
      relayUrl: 'https://relay.loop-now.app',
      signedIn: false,
      accountId: null,
      account: null,
      signedInAt: null,
      signIn: null,
      error: null,
    }),
  ),
  // Settings asks the relay again for the account's name and email: it answers whatever GET /relay-account answers
  // (tests override that one).
  http.post(apiUrl('/relay-account/refresh'), async () => HttpResponse.json(await (await fetch(apiUrl('/relay-account'))).json())),
  http.get(apiUrl('/tunnel'), () =>
    HttpResponse.json({
      enabled: false,
      state: 'off',
      hostname: null,
      url: null,
      error: null,
      errorCode: null,
      retryAt: null,
      download: null,
      cloudflared: null,
    }),
  ),
  http.get(apiUrl('/device-pairings/:pairingId'), ({ params }) =>
    HttpResponse.json({
      id: String(params.pairingId),
      state: 'open',
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      device: null,
    }),
  ),
  http.get(apiUrl('/devices'), () => HttpResponse.json({ devices: [] })),
  // The terminal: off by default, so the sidebar shows no Terminal entry (terminal tests override these).
  http.get(apiUrl('/terminal-access'), () => HttpResponse.json({ allowed: false, reason: 'off' })),
  http.get(apiUrl('/terminal-settings'), () => HttpResponse.json({ enabled: false, source: null, unavailable: null, confirmation: 'desktop' })),
  http.get(apiUrl('/terminal-usage'), () => HttpResponse.json({ events: [] })),
  http.get(apiUrl('/terminals'), () => HttpResponse.json(errorBody('terminal_unavailable', 'The terminal is off.', { details: { reason: 'off' } }), { status: 403 })),
  // Read wherever a path can be chosen (whether this computer's dialog can be shown in a browser): false unless a test says otherwise.
  http.get(apiUrl('/context'), () => HttpResponse.json(context)),
  http.get(apiUrl('/projects/:projectId/local-directories'), () => HttpResponse.json({ revision: 0, directories: [] })),
  http.get(apiUrl('/agents/:agentId/local-directories'), () => HttpResponse.json({ revision: 0, directories: [], projectId: null, inherited: [] })),
  http.get(apiUrl('/agents/:agentId/queue'), ({ params }) => HttpResponse.json({ agentId: params.agentId, items: [] })),
  // Messages to you: by default no exchanges and nothing waiting on you (tests that need them override with fakeInbox).
  http.get(apiUrl('/agents/:agentId/console-messages'), () => HttpResponse.json({ messages: [], nextCursor: null })),
  http.get(apiUrl('/inbox/pending'), () => HttpResponse.json({ questions: [], unread: [], byAgent: [], byTask: [] })),
  http.get(apiUrl('/tasks/:taskId/nodes/:nodeRunId/queue'), ({ params }) => HttpResponse.json({ taskId: params.taskId, nodeRunId: params.nodeRunId, runtimeId: '00000000-0000-7000-8000-000000000000', items: [] })),
  http.get(apiUrl('/tasks/:taskId/nodes/:nodeRunId/runs/:runId/timeline'), () => HttpResponse.json(unknownEndpointBody(), { status: 404 })),
  http.get(apiUrl('/health'), () => HttpResponse.json({ ok: true, database: { ok: true, error: null, walBytes: { data: 0, events: 0 }, walWarning: false } })),
  http.get(apiUrl('/projects/:projectId/prompt'), () => HttpResponse.json({ prompt: '', promptVersion: 1 })),
  http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })),
  // Plugin README: none by default (for installed plugins, supply it through the readmes of fakePlugins).
  http.get(apiUrl('/plugins/:pluginId/readme'), () => HttpResponse.json({ file: null, markdown: null, truncated: false })),
  http.get(apiUrl('/plugin-previews/:previewId/readme'), () => HttpResponse.json({ file: null, markdown: null, truncated: false })),
  // The left sidebar renders all projects as a tree and platform Agents separately: empty by default.
  http.get(apiUrl('/projects/:projectId/agents'), () => HttpResponse.json({ agents: [] })),
  http.get(apiUrl('/platform/agents'), () => HttpResponse.json({ agents: [] })),
)
