import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { routes } from '@/app/routes'
import {
  agentsUrl,
  apiUrl,
  context,
  defaultAgentPath,
  makeActivity,
  makeAgent,
  makeMessage,
  makePermissionRequest,
  makeRun,
  makeStatus,
  platformAgentsUrl,
  toListItem,
} from '@/test/api'
import { renderChat } from '@/test/chat'
import { agentParty, consoleParty, makeInboxMessage, pendingOf } from '@/test/inbox'
import { tasksPath } from '@/api/tasks'
import { agentPath } from '@/lib/scope'
import { defaultProject, projectsUrl } from '@/test/api'
import { makeTaskDetail, taskListHandler } from '@/test/tasks'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import { lastChat, resetLaunchForTests } from './last-chat'

// The phone shell is used below 640px: every "(width < …)" query matches, as on a phone held upright.
const defaultMatchMedia = window.matchMedia
const defaultUserAgent = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')

// The queries that match: an upright phone (every "(width < …)" query) by default; a phone turned sideways matches only the
// phone shell's short-touch-screen part (it is wider than the drawer breakpoint).
let sideways = false
const matchesQuery = (query: string) =>
  sideways ? query.includes('(max-height: 31.25rem) and (pointer: coarse)') : query.startsWith('(width <')

beforeEach(() => {
  sideways = false
  window.matchMedia = ((query: string) => ({
    matches: matchesQuery(query),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia
})

afterEach(() => {
  window.matchMedia = defaultMatchMedia
  if (defaultUserAgent) Object.defineProperty(window.navigator, 'userAgent', defaultUserAgent)
  const win = window as unknown as Record<string, unknown>
  delete win.ReactNativeWebView
  delete win.__loopNowAppActions
  lastChat.clear()
})

// Inside the Loop Now phone app: its user agent token, and the bridge recording what the console posts.
function inPhoneApp(actions = true) {
  Object.defineProperty(window.navigator, 'userAgent', { value: `${navigator.userAgent} LoopNowApp/0.5.0`, configurable: true })
  const posted: unknown[] = []
  const win = window as unknown as Record<string, unknown>
  win.ReactNativeWebView = { postMessage: (message: string) => posted.push(JSON.parse(message)) }
  if (actions) win.__loopNowAppActions = 1
  return posted
}

const agent = makeAgent({ name: 'Coordinator', model: { provider: 'claude-code', modelId: 'opus' }, runtime: 'claude-code', permissionMode: 'supervised' })
const peer = makeAgent({ name: 'Reviewer' })
const running = makeRun({ status: 'running', endedAt: null })
const push = makePermissionRequest({ agentId: agent.id, runId: running.id, title: 'git push origin main', detail: 'git push origin main --force-with-lease' })
const snapshot = (requests: Schemas['PermissionRequest'][]) => ({
  status: makeStatus(agent.id, { busy: true, currentRun: running, permissionRequests: requests }),
  currentText: 'Pushing first.',
  queuedRuns: [],
  queueItems: [],
})
const bar = () =>
  waitFor(() => {
    const element = document.querySelector<HTMLElement>('[data-phone-bar]')
    if (!element) throw new Error('The phone top bar is not there')
    return element
  })
const peers = http.get(agentsUrl, () => HttpResponse.json({ agents: [toListItem(agent), toListItem(peer)] }))

describe('phone shell', () => {
  it('uses the phone composer as the only free answer field and labels both headers as questions', async () => {
    const question = makePermissionRequest({ ...push, kind: 'question', question: { questions: [
      { id: 'color', question: 'Which color?', allowOther: true, multiSelect: false, options: [{ id: 'b', label: 'Blue' }] },
    ] } })
    const answers: unknown[] = []
    const answer = http.post(apiUrl('/permission-requests/:id/answer'), async ({ request }) => {
      answers.push(await request.json())
      return HttpResponse.json({ ...question, state: 'approved' })
    })
    const { user, emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Choose', run: running })], handlers: [answer, peers] })
    await emit('snapshot', snapshot([question]))
    expect(await bar()).toHaveTextContent('Waiting for your answer')
    expect(document.querySelector('[data-agent-header]')).toHaveTextContent('Waiting for your answer')
    expect(screen.getByText('Which color?')).toBeInTheDocument()
    await user.type(screen.getByRole('textbox'), 'Green{Enter}')
    await waitFor(() => expect(answers).toEqual([{ decision: 'approve', answers: [{ id: 'color', other: 'Green' }] }]))
  })

  it("one top bar carries the Agent's name and state; the waiting request is docked above the message box and only pointed to in the reply", async () => {
    const answers: { id: string; body: Schemas['PermissionAnswer'] }[] = []
    const answer = http.post(apiUrl('/permission-requests/:id/answer'), async ({ params, request }) => {
      const body = (await request.json()) as Schemas['PermissionAnswer']
      answers.push({ id: String(params.id), body })
      return HttpResponse.json({ ...push, state: 'approved', answeredAt: '2026-10-12T08:01:00Z' })
    })
    const { user, emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Push', run: running })], handlers: [answer, peers] })
    await emit('snapshot', snapshot([push]))

    const top = await bar()
    await waitFor(() => expect(within(top).getByRole('heading', { level: 1 })).toHaveTextContent('Coordinator'))
    expect(within(top).getByText('Waiting for your approval')).toBeInTheDocument()
    // The Agent page's own header and tabs step aside; the old narrow header is gone.
    expect(document.querySelector('[data-agent-header]')).toHaveClass('hidden')
    expect(document.querySelector('[data-mobile-header]')).toBeNull()

    expect(screen.getByText('Waiting for your approval below')).toBeInTheDocument()
    const dock = document.querySelector<HTMLElement>('[data-approval-dock]')!
    expect(within(dock).getByText('git push origin main --force-with-lease')).toBeInTheDocument()
    expect(document.querySelectorAll('[data-permission-request]')).toHaveLength(1)
    await user.click(within(dock).getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(answers).toEqual([{ id: push.id, body: { decision: 'approve' } }]))
  })

  it('a request to change projects or Agents docks too: what changes scrolls in a few lines, and Approve answers it', async () => {
    const createLead = makePermissionRequest({
      agentId: agent.id,
      runId: running.id,
      kind: 'manage',
      title: 'Coordinator wants to create the Agent lead in the project hello-world as its Manager',
      detail: null,
      manage: {
        action: 'create_agent',
        target: { kind: 'agent', id: null, name: 'lead', projectId: defaultProject.id, projectName: 'hello-world' },
        asker: { agentId: agent.id, name: 'Coordinator', projectId: null, projectName: null, isManager: false, permissionMode: 'supervised' },
        changes: [
          { field: 'name', from: null, to: 'lead' },
          { field: 'project', from: null, to: 'hello-world' },
          { field: 'manager', from: null, to: 'lead' },
        ],
        createsFolder: false,
      },
    })
    const answers: string[] = []
    const answer = http.post(apiUrl('/permission-requests/:id/answer'), ({ params }) => {
      answers.push(String(params.id))
      return HttpResponse.json({ ...createLead, state: 'approved', answeredAt: '2026-10-12T08:01:00Z', answeredVia: 'this_computer' })
    })
    const { user, emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Set up a project', run: running })], handlers: [answer, peers] })
    await emit('snapshot', snapshot([createLead]))
    const dock = await waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-approval-dock]')
      if (!element) throw new Error('nothing docked')
      return element
    })
    const card = dock.querySelector<HTMLElement>('[data-manage]')!
    expect(card).toHaveAttribute('data-layout', 'dock')
    expect(within(card.querySelector<HTMLElement>('[data-dock-detail]')!).getByText('hello-world')).toBeInTheDocument()
    expect(document.querySelectorAll('[data-permission-request]')).toHaveLength(1)
    await user.click(within(dock).getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(answers).toEqual([createLead.id]))
  })

  it("the docked request is rejected with a reason in place", async () => {
    const answers: Schemas['PermissionAnswer'][] = []
    const answer = http.post(apiUrl('/permission-requests/:id/answer'), async ({ request }) => {
      answers.push((await request.json()) as Schemas['PermissionAnswer'])
      return HttpResponse.json({ ...push, state: 'rejected', reason: 'Not on main', answeredAt: '2026-10-12T08:01:00Z' })
    })
    const { user, emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Push', run: running })], handlers: [answer, peers] })
    await emit('snapshot', snapshot([push]))
    const dock = document.querySelector<HTMLElement>('[data-approval-dock]')!
    await user.click(within(dock).getByRole('button', { name: 'Reject with reason…' }))
    await user.type(within(dock).getByRole('textbox', { name: 'Reason to reject' }), 'Not on main')
    await user.click(within(dock).getByRole('button', { name: 'Reject with reason' }))
    await waitFor(() => expect(answers).toEqual([{ decision: 'reject', reason: 'Not on main' }]))
  })

  it("the Agent's name opens its menu: another Agent of the project, its other pages, and back to the conversation from them", async () => {
    const { user } = await renderChat({ agent, handlers: [peers] })
    const top = await bar()
    await user.click(await within(top).findByRole('button', { name: /^Coordinator: switch Agent/ }))
    const menu = await screen.findByRole('dialog', { name: 'Coordinator' })
    expect(within(menu).getByRole('link', { name: /Reviewer/ })).toHaveAttribute('href', defaultAgentPath(peer.id, 'chat'))
    expect(within(menu).getByText('Model and approvals')).toBeInTheDocument()
    expect(within(menu).getByRole('button', { name: /Background tasks/ })).toBeInTheDocument()
    await user.click(within(menu).getByRole('link', { name: 'Config' }))
    const back = await within(await bar()).findByRole('link', { name: 'Back to the conversation' })
    expect(back).toHaveAttribute('href', defaultAgentPath(agent.id, 'chat'))
  })

  it("the faces in the Agent's menu show how each Agent is doing", async () => {
    const list = http.get(agentsUrl, () =>
      HttpResponse.json({
        agents: [
          { ...toListItem(agent), activity: makeActivity({ state: 'done', unseen: true }) },
          { ...toListItem(peer), activity: makeActivity({ state: 'waiting' }) },
        ],
      }),
    )
    const { user } = await renderChat({ agent, handlers: [list] })
    await user.click(await within(await bar()).findByRole('button', { name: /^Coordinator: switch Agent/ }))
    const menu = await screen.findByRole('dialog', { name: 'Coordinator' })
    await waitFor(() => expect(Array.from(menu.querySelectorAll('[data-agent-face]'), (face) => face.getAttribute('data-mood'))).toEqual(['happy', 'wait']))
  })

  it('✎ starts a new session after asking once', async () => {
    const sent: Schemas['SendMessageInput'][] = []
    const send = http.post(apiUrl(`/agents/${agent.id}/messages`), async ({ request }) => {
      sent.push((await request.json()) as Schemas['SendMessageInput'])
      return HttpResponse.json({ handled: true, source: 'platform', plugin: '', reply: null, command: 'new', resetSession: { state: 'none', epoch: 2 } })
    })
    const { user } = await renderChat({ agent, handlers: [send, peers] })
    await user.click(await within(await bar()).findByRole('button', { name: 'New conversation' }))
    const sheet = await screen.findByRole('dialog', { name: 'Start a new session?' })
    expect(sent).toEqual([])
    await user.click(within(sheet).getByRole('button', { name: 'Start a new session' }))
    await waitFor(() => expect(sent).toEqual([{ text: '/new' }]))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Start a new session?' })).toBeNull())
  })

  it('the composer is one row: + opens photos, the folder and commands; send sits under the thumb', async () => {
    const { user } = await renderChat({ agent, handlers: [peers] })
    const composer = document.querySelector<HTMLElement>('[data-phone-composer]')!
    expect(within(composer).getByRole('textbox', { name: 'Message' })).toBeInTheDocument()
    expect(document.querySelector('[data-chat-toolbar]')).toBeNull()
    await user.click(within(composer).getByRole('button', { name: 'Add a photo, a file or a command' }))
    const sheet = await screen.findByRole('dialog', { name: 'Add a photo, a file or a command' })
    expect(within(sheet).getByRole('link', { name: /File/ })).toHaveAttribute('href', defaultAgentPath(agent.id, 'chat').replace(/chat$/, 'folder'))
    await user.click(within(sheet).getByRole('button', { name: 'Command' }))
    await waitFor(() => expect(within(composer).getByRole('textbox', { name: 'Message' })).toHaveValue('/'))
  })

  it('the drawer marks the Agent waiting for an approval and keeps Tasks, Overview and Settings at the bottom', async () => {
    const question = makeInboxMessage({
      from: agentParty(peer),
      to: consoleParty,
      text: 'Reviewer wants to run a command',
      question: { kind: 'permission', permissionRequestId: push.id, options: [{ id: '1', label: 'Approve' }, { id: '2', label: 'Reject' }], expiresAt: '2026-10-13T08:00:00Z', state: 'open', answer: null },
    })
    const pending = http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pendingOf([question], () => context.project.id)))
    const { user } = await renderChat({ agent, handlers: [peers, pending] })
    const menuButton = await within(await bar()).findByRole('button', { name: /Open navigation/ })
    // Something waits elsewhere: a dot on ☰.
    await waitFor(() => expect(menuButton).toHaveAccessibleName('Open navigation · Something waits for you elsewhere'))
    await user.click(menuButton)
    const drawer = await screen.findByRole('navigation', { name: 'Main navigation' })
    await waitFor(() => expect(within(drawer).getByText('Reviewer needs your approval')).toBeInTheDocument())
    for (const [name, href] of [['Tasks', '/tasks'], ['Overview', '/'], ['Settings', '/settings']] as const) {
      expect(within(drawer).getByRole('link', { name: new RegExp(`^${name}`) })).toHaveAttribute('href', href)
    }
    expect(within(drawer).getByRole('button', { name: /^Computer: / })).toBeInTheDocument()
    expect(within(drawer).queryByRole('button', { name: /Account and settings/ })).toBeNull()
  })

  it('Settings opens as a list of rows, and each tab has a way back to it', async () => {
    server.use(...baseHandlers([agent]))
    const { router } = renderRoutes(routes, '/settings')
    const list = await screen.findByRole('region', { name: 'Platform' })
    expect(within(list).getByRole('link', { name: /Plugin market/ })).toHaveAttribute('href', '/plugins')
    expect(screen.getByRole('link', { name: /Remote access/ })).toHaveAttribute('href', '/settings/devices')
    expect(screen.getByRole('link', { name: /Language/ })).toHaveAttribute('href', '/settings/general#settings-language')
    await router.navigate('/settings/general')
    const back = await within(await bar()).findByRole('link', { name: 'Settings' })
    expect(back).toHaveAttribute('href', '/settings')
    expect(router.state.location.pathname).toBe('/settings/general')
  })

  it('Settings offers Get started while the first run is not done: it leads back to the Guide, and is gone once the first run is done', async () => {
    const guide = makeAgent({ id: '00000000-0000-7000-8000-00000000a009', scope: 'platform', projectId: null, name: 'Guide' })
    server.use(http.get(platformAgentsUrl, () => HttpResponse.json({ agents: [toListItem(guide)] })), http.get(agentsUrl, () => HttpResponse.json({ agents: [] })), ...baseHandlers([guide]))
    window.localStorage.setItem('loop-now.firstRun', JSON.stringify({ guideId: guide.id }))
    const user = userEvent.setup()
    const first = renderRoutes(routes, '/settings')
    const start = await screen.findByRole('link', { name: /Get started/ })
    expect(start).toHaveAttribute('href', '/start')
    // An AI coding tool is ready and the Guide exists; seeing the Guide's last reply is the step left.
    await waitFor(() => expect(start).toHaveTextContent('1 step left'))
    await user.click(start)
    await waitFor(() => expect(first.router.state.location.pathname).toBe(agentPath({ kind: 'platform' }, guide.id, 'chat')))
    first.unmount()

    window.localStorage.setItem('loop-now.firstRun', JSON.stringify({ guideId: guide.id, done: true }))
    renderRoutes(routes, '/settings')
    await screen.findByRole('region', { name: 'Platform' })
    expect(screen.queryByRole('link', { name: /Get started/ })).toBeNull()
  })

  it('inside the phone app the console tells the app it draws its own bar and offers the app actions', async () => {
    const posted = inPhoneApp()
    const { user } = await renderChat({ agent, handlers: [peers] })
    await waitFor(() => expect(posted).toContainEqual(expect.objectContaining({ type: 'phone-bar', shown: true })))
    await user.click(await within(await bar()).findByRole('button', { name: /Open navigation/ }))
    await user.click(await screen.findByRole('button', { name: /^Computer: / }))
    const sheet = await screen.findByRole('dialog', { name: 'Your computers' })
    await user.click(within(sheet).getByRole('button', { name: 'All computers' }))
    expect(posted).toContainEqual({ type: 'show-computers' })
  })

  it('an older phone app gets no app actions it could not take', async () => {
    inPhoneApp(false)
    const { user } = await renderChat({ agent, handlers: [peers] })
    await user.click(await within(await bar()).findByRole('button', { name: /Open navigation/ }))
    await user.click(await screen.findByRole('button', { name: /^Computer: / }))
    const sheet = await screen.findByRole('dialog', { name: 'Your computers' })
    expect(within(sheet).queryByRole('button', { name: 'All computers' })).toBeNull()
  })

  it('the phone app opens on the conversation the person had open last', async () => {
    inPhoneApp()
    lastChat.write(defaultAgentPath(agent.id, 'chat'))
    resetLaunchForTests()
    server.use(...baseHandlers([agent]))
    const { router } = renderRoutes(routes, '/')
    await waitFor(() => expect(router.state.location.pathname).toBe(defaultAgentPath(agent.id, 'chat')))
  })

  it('the task list is a row of status chips and one tappable row per task; the other filters wait behind the search button', async () => {
    const base = makeTaskDetail(defaultProject.id, defaultProject.name).task
    const tasks: Schemas['TaskSummary'][] = [
      { ...base, id: '00000000-0000-7000-8000-000000000501', number: 41, title: 'Phone shell', status: 'running', reason: null, reasonCode: null },
      { ...base, id: '00000000-0000-7000-8000-000000000502', number: 42, title: 'Onboarding', status: 'blocked', reason: 'Two checks failed', reasonCode: null },
    ]
    server.use(...baseHandlers([agent]), http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })), taskListHandler(tasks))
    const user = userEvent.setup()
    renderRoutes(routes, tasksPath(defaultProject.name))
    const row = (await screen.findByText('Phone shell')).closest('a')!
    expect(row).toHaveAttribute('href', `${tasksPath(defaultProject.name)}/${tasks[0].id}`)
    expect(screen.getByRole('group', { name: 'Status filter' })).toBeInTheDocument()
    const filters = document.querySelector<HTMLElement>('[data-task-filters]')!
    expect(filters).toHaveClass('hidden')
    await user.click(within(await bar()).getByRole('button', { name: 'Search and filter' }))
    expect(filters).not.toHaveClass('hidden')
  })

  it('"Needs you" comes right after All and lists the tasks waiting for the person: an open question or an approval, not a timer', async () => {
    const base = makeTaskDetail(defaultProject.id, defaultProject.name).task
    const task = (n: number, title: string, status: Schemas['TaskStatus']): Schemas['TaskSummary'] => ({
      ...base,
      id: `00000000-0000-7000-8000-0000000005${n}`,
      number: n,
      title,
      status,
      reason: null,
      reasonCode: null,
      currentNodeRunId: `00000000-0000-7000-8000-0000000006${n}`,
      currentNodes: [{ nodeRunId: `00000000-0000-7000-8000-0000000006${n}`, stepId: 'work', stepTitle: 'Work', agentId: agent.id, branch: null }],
    })
    const tasks = [task(51, 'Phone shell', 'running'), task(52, 'Timer only', 'waiting'), task(53, 'Mock-ups', 'waiting'), task(54, 'Approval needed', 'running')]
    // #53 asked the person a question; #54's step waits for an approval; #52 only sleeps until a time; #51 just runs.
    const question = makeInboxMessage({
      from: agentParty(agent),
      to: consoleParty,
      text: 'Build from these mock-ups?',
      task: { taskId: tasks[2].id, nodeRunId: tasks[2].currentNodes[0].nodeRunId, runtimeId: '00000000-0000-7000-8000-000000000999' },
      question: { options: [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }], expiresAt: '2026-10-13T08:00:00Z', state: 'open', answer: null },
    })
    const approvalNode = tasks[3].currentNodes[0].nodeRunId
    server.use(
      ...baseHandlers([agent]),
      http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })),
      http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pendingOf([question], () => defaultProject.id))),
      http.get(apiUrl('/tasks/:taskId/nodes/:nodeRunId/permission-requests'), ({ params }) =>
        HttpResponse.json({
          taskId: String(params.taskId),
          nodeRunId: String(params.nodeRunId),
          runtimeId: '00000000-0000-7000-8000-000000000999',
          requests: params.nodeRunId === approvalNode ? [makePermissionRequest({ taskId: tasks[3].id, nodeRunId: approvalNode, title: 'make deploy' })] : [],
        }),
      ),
      taskListHandler(tasks),
    )
    const user = userEvent.setup()
    renderRoutes(routes, tasksPath(defaultProject.name))
    await screen.findByText('Phone shell')
    const group = screen.getByRole('group', { name: 'Status filter' })
    await waitFor(() => expect(within(group).getAllByRole('button')[1]).toHaveTextContent('Needs you2'))
    expect(within(group).getAllByRole('button').map((chip) => chip.textContent)).toEqual(['All4', 'Needs you2', 'In progress4', 'Blocked0', 'Completed0', 'Cancelled0'])
    await user.click(within(group).getAllByRole('button')[1])
    await waitFor(() => expect(screen.queryByText('Phone shell')).toBeNull())
    expect(screen.getByText('Mock-ups')).toBeInTheDocument()
    expect(screen.getByText('Approval needed')).toBeInTheDocument()
    expect(screen.queryByText('Timer only')).toBeNull()
  })

  it('"Needs you" reads every page of active tasks, counts only what the search keeps, and follows the order', async () => {
    const base = makeTaskDetail(defaultProject.id, defaultProject.name).task
    const minute = (n: number) => new Date(Date.UTC(2026, 10, 2, 0, 0, 0) + n * 60_000).toISOString()
    const task = (n: number, title: string, status: Schemas['TaskStatus'], updated: number): Schemas['TaskSummary'] => ({
      ...base,
      id: `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`,
      number: n,
      title,
      status,
      reason: null,
      reasonCode: null,
      updatedAt: minute(updated),
      createdAt: minute(updated),
      currentNodeRunId: `00000000-0000-7000-8001-${String(n).padStart(12, '0')}`,
      currentNodes: [{ nodeRunId: `00000000-0000-7000-8001-${String(n).padStart(12, '0')}`, stepId: 'work', stepTitle: 'Work', agentId: agent.id, branch: null }],
    })
    // 150 busy tasks updated after #5, so #5 (waiting for an approval) is on the second page of active tasks; #3 asks a question.
    const busy = Array.from({ length: 150 }, (_, i) => task(1000 + i, `Busy ${i}`, 'running', 100 + i))
    const tasks = [...busy, task(3, 'Colour question', 'waiting', 50), task(5, 'Approval needed', 'running', 10)]
    const question = makeInboxMessage({
      from: agentParty(agent),
      to: consoleParty,
      text: 'Which colour?',
      task: { taskId: tasks[150].id, nodeRunId: tasks[150].currentNodes[0].nodeRunId, runtimeId: '00000000-0000-7000-8000-000000000999' },
      question: { options: [{ id: '1', label: 'Blue' }, { id: '2', label: 'Red' }], expiresAt: '2026-10-13T08:00:00Z', state: 'open', answer: null },
    })
    const approvalNode = tasks[151].currentNodes[0].nodeRunId
    const seen: URLSearchParams[] = []
    server.use(
      ...baseHandlers([agent]),
      http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })),
      http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pendingOf([question], () => defaultProject.id))),
      http.get(apiUrl('/tasks/:taskId/nodes/:nodeRunId/permission-requests'), ({ params }) =>
        HttpResponse.json({
          taskId: String(params.taskId),
          nodeRunId: String(params.nodeRunId),
          runtimeId: '00000000-0000-7000-8000-000000000999',
          requests: params.nodeRunId === approvalNode ? [makePermissionRequest({ title: 'make deploy' })] : [],
        }),
      ),
      taskListHandler(tasks, seen),
    )
    const { router } = renderRoutes(routes, `${tasksPath(defaultProject.name)}?status=waiting`)
    const group = await screen.findByRole('group', { name: 'Status filter' })
    await waitFor(() => expect(within(group).getAllByRole('button')[1]).toHaveTextContent('Needs you2'))
    expect(seen.map((params) => params.get('page'))).toContain('2')
    const titles = () => screen.getAllByText(/^(Colour question|Approval needed)$/).map((node) => node.textContent)
    await waitFor(() => expect(titles()).toEqual(['Colour question', 'Approval needed']))

    // Number, low to high: #3 before #5.
    await router.navigate(`${tasksPath(defaultProject.name)}?status=waiting&sort=number&order=asc`)
    await waitFor(() => expect(titles()).toEqual(['Colour question', 'Approval needed']))
    await router.navigate(`${tasksPath(defaultProject.name)}?status=waiting&sort=number&order=desc`)
    await waitFor(() => expect(titles()).toEqual(['Approval needed', 'Colour question']))

    // A search the waiting tasks do not match: Needs you 0 and its empty line, as the other tabs count it.
    await router.navigate(`${tasksPath(defaultProject.name)}?status=waiting&q=Busy%201`)
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'Status filter' })).getAllByRole('button')[1]).toHaveTextContent('Needs you0'))
    expect(screen.getByText('No task is waiting for you')).toBeInTheDocument()
    await router.navigate(`${tasksPath(defaultProject.name)}?status=waiting&q=%235`)
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'Status filter' })).getAllByRole('button')[1]).toHaveTextContent('Needs you1'))
    expect(titles()).toEqual(['Approval needed'])
  })

  it("the drawer's search finds tasks by title too", async () => {
    const base = makeTaskDetail(defaultProject.id, defaultProject.name).task
    const tasks: Schemas['TaskSummary'][] = [
      { ...base, id: '00000000-0000-7000-8000-000000000521', number: 175, title: 'Download updates on click', status: 'completed', reason: null, reasonCode: null },
    ]
    const seen: URLSearchParams[] = []
    const { user } = await renderChat({ agent, handlers: [peers, http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })), taskListHandler(tasks, seen)] })
    await user.click(await within(await bar()).findByRole('button', { name: /Open navigation/ }))
    const drawer = await screen.findByRole('navigation', { name: 'Main navigation' })
    await user.type(within(drawer).getByRole('searchbox', { name: 'Search Agents, projects and tasks' }), 'updates on')
    const found = await within(drawer).findByRole('link', { name: /Download updates on click/ })
    expect(found).toHaveAttribute('href', `${tasksPath(defaultProject.name)}/${tasks[0].id}`)
    expect(seen.at(-1)?.get('q')).toBe('updates on')
    expect(within(drawer).queryByText('No matching Agents, projects or tasks')).toBeNull()
  })

  it('a phone turned sideways keeps the phone shell: one bar, the drawer, and the message box on screen', async () => {
    sideways = true
    const { user } = await renderChat({ agent, handlers: [peers] })
    const top = await bar()
    await waitFor(() => expect(within(top).getByRole('heading', { level: 1 })).toHaveTextContent('Coordinator'))
    expect(document.querySelector('[data-mobile-header]')).toBeNull()
    expect(document.querySelector('[data-phone-composer]')).toBeInTheDocument()
    await user.click(within(top).getByRole('button', { name: /Open navigation/ }))
    expect(await screen.findByRole('navigation', { name: 'Main navigation' })).toBeVisible()
  })

  it('links a pending runtime question to chat without offering an empty approval', async () => {
    const question = makeInboxMessage({
      from: agentParty(agent), to: consoleParty,
      text: 'Permission request (in a reply, question): Which color?\nBlue or green',
      question: { kind: 'permission', permissionRequestId: push.id, options: [], expiresAt: '2099-01-01T00:00:00Z', state: 'open', answer: null },
    })
    server.use(
      ...baseHandlers([agent]),
      http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pendingOf([question], () => context.project.id))),
      http.get(apiUrl('/usage'), () => HttpResponse.json({ from: null, to: null, rows: [] })),
      http.get(apiUrl('/anomalies'), () => HttpResponse.json({ items: [], total: 0, nextCursor: null })),
    )
    renderRoutes(routes, '/')
    const card = (await screen.findByText('Which color?')).closest('li')!
    expect(card).toHaveTextContent('Asks you')
    expect(within(card).queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(within(card).getByRole('link', { name: 'Answer' })).toHaveAttribute('href', `/agents/${agent.id}/chat`)
  })

  it('"Needs you" leads the overview with Approve right on an approval', async () => {
    const question = makeInboxMessage({
      from: agentParty(agent),
      to: consoleParty,
      text: 'Coordinator wants to run a command: git push',
      question: { kind: 'permission', permissionRequestId: push.id, options: [{ id: '1', label: 'Approve' }, { id: '2', label: 'Reject' }], expiresAt: '2026-10-13T08:00:00Z', state: 'open', answer: null },
    })
    const answers: string[] = []
    server.use(
      ...baseHandlers([agent]),
      http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pendingOf([question], () => context.project.id))),
      http.get(apiUrl('/usage'), () => HttpResponse.json({ from: null, to: null, rows: [] })),
      http.get(apiUrl('/anomalies'), () => HttpResponse.json({ items: [], total: 0, nextCursor: null })),
      http.post(apiUrl('/permission-requests/:id/answer'), ({ params }) => {
        answers.push(String(params.id))
        return HttpResponse.json({ ...push, state: 'approved', answeredAt: '2026-10-12T08:01:00Z' })
      }),
    )
    const user = userEvent.setup()
    renderRoutes(routes, '/')
    const card = (await screen.findByText('Coordinator wants to run a command: git push')).closest('li')!
    await user.click(within(card).getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(answers).toEqual([push.id]))
  })
})
