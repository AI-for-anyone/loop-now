import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse, type HttpHandler } from 'msw'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { routes } from '@/app/routes'
import { PHONE_OPEN_TASKS_KEY, SIDEBAR_EXPANDED_PROJECTS_KEY, SIDEBAR_FOLDED_TASKS_KEY } from '@/app/sidebar-tree-state'
import { agentsUrl, apiUrl, defaultProject, errorBody, makeActivity, makeAgent, makeMessage, makeMessagePage, makePermissionRequest, makeProject, makeRun, makeStatus, makeTaskStep, projectsUrl, toListItem } from '@/test/api'
import { agentParty, consoleParty, externalParty, fakeInbox, makeIdentity, makeInboxMessage, pendingOf, summaryOf } from '@/test/inbox'
import { FakeIntersectionObserver } from '@/test/intersection-observer'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { actAsPhone, baseHandlers, findProjectAgentsList, openInPanel, openPhoneDrawer, resizableWindow, setWindowWidth, sidebar, userMenuButton } from '@/test/shell'
import { makeTaskDetail, taskListHandler } from '@/test/tasks'

type Message = Schemas['InboxMessage']
type Task = Schemas['TaskSummary']

const main = makeAgent({ name: 'loop-now-main', isManager: true, runtime: 'claude-code', model: { provider: 'claude-code', modelId: 'opus' } })
const web = makeAgent({ name: 'loop-now-web' })
const project = { ...defaultProject, managerAgentId: main.id, agentCount: 2, firstAgentIds: [main.id, web.id] }

const ask = (text: string, options: string[], from = main, task: Message['task'] = null) =>
  makeInboxMessage({ from: agentParty(from), to: consoleParty, text, whenBusy: null, task, question: { options: options.map((label, i) => ({ id: String(i + 1), label })), expiresAt: '2099-01-01T00:00:00Z', state: 'open', answer: null } })

function makeTask(number: number, title: string, overrides: Partial<Task> = {}): Task {
  return { ...makeTaskDetail(project.id, project.name).task, id: `00000000-0000-7000-8000-0000000007${String(number).padStart(2, '0')}`, number, title, status: 'running', reason: null, ...overrides }
}

function setup({
  path = '/skills',
  messages = [],
  agents = [toListItem(main), toListItem(web)],
  tasks = [],
  projects = [project],
  expanded = [project.id],
  handlers = [],
}: { path?: string; messages?: Message[]; agents?: Schemas['AgentListItem'][]; tasks?: Task[]; projects?: Schemas['Project'][]; expanded?: string[]; handlers?: HttpHandler[] } = {}) {
  window.localStorage.setItem(SIDEBAR_EXPANDED_PROJECTS_KEY, JSON.stringify(expanded))
  const inbox = fakeInbox({ messages, projectOf: () => project.id })
  const state = { agents, tasks }
  server.use(
    ...handlers,
    http.get(projectsUrl, () => HttpResponse.json({ projects })),
    http.get(agentsUrl, () => HttpResponse.json({ agents: state.agents })),
    taskListHandler(() => state.tasks),
    ...inbox.handlers,
    ...baseHandlers([main, web]),
  )
  const user = userEvent.setup()
  const view = renderRoutes(routes, path)
  return { user, inbox, state, ...view }
}

const waitingList = () => screen.findByRole('list', { name: /waits? for you$/ })
const card = () => screen.getByRole('dialog')
const press = (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Meta>}j{/Meta}')

describe('Rows of Agents', () => {
  const at = '2026-10-12T08:00:00Z'
  const row = async (activity: Partial<Schemas['AgentActivity']>, overrides: Partial<Schemas['AgentListItem']> = {}, messages: Message[] = []) => {
    setup({ agents: [{ ...toListItem(main), ...overrides, activity: makeActivity({ at, ...activity }) }], messages })
    return within(await findProjectAgentsList()).findByRole('link', { name: /^loop-now-main/ })
  }

  it('say who and one status; what it does is in the tooltip and in the words a screen reader reads', async () => {
    const link = await row({ state: 'busy', kind: 'command', text: 'npm test' }, { busy: true })
    expect(link).toHaveAttribute('data-tone', 'busy')
    expect(link).toHaveAccessibleName('loop-now-main · Manager · Working · Running npm test · Claude Code')
    expect(link).toHaveTextContent(/^loop-now-main$/)
    expect(link).toHaveAttribute('title', 'loop-now-main\nManager\nWorking\nRunning npm test\nClaude Code')
    expect(link.querySelectorAll('[data-status]')).toHaveLength(1)
    expect(link.querySelector('[data-status-spinner]')).toHaveClass('motion-safe:animate-spin')
    expect(link.querySelector('[data-runtime]')).toBeNull()
    expect(link.querySelector('[data-manager]')).toBeInTheDocument()
  })

  it('at rest the mark of its CLI stands in the place of the status', async () => {
    const link = await row({ state: 'done', text: 'Merged.' })
    expect(link).toHaveAttribute('data-tone', 'rest')
    expect(link.querySelector('[data-status] [data-runtime]')).toBeInTheDocument()
    expect(link).toHaveAttribute('title', expect.stringMatching(/^loop-now-main\nManager\nLast reply: .+\nMerged\.\nClaude Code$/))
  })

  it('amber while it waits for the person, with what for', async () => {
    const link = await row({ state: 'waiting', kind: 'approval', text: 'git push' })
    expect(link).toHaveAttribute('data-tone', 'wait')
    expect(link).toHaveAccessibleName(/Stopped for your approval/)
    expect(link.querySelector('[data-dot]')).toHaveClass('bg-attention-dot')
  })

  it('a reply not seen yet is bold with a dot, a failed one has a red dot; once seen the row is quiet', async () => {
    const { state, client } = setup({ agents: [
      { ...toListItem(main), activity: makeActivity({ state: 'done', at, text: 'Merged.', unseen: true }) },
      { ...toListItem(web), activity: makeActivity({ state: 'failed', at, text: 'Out of quota', unseen: true }) },
    ] })
    const list = await findProjectAgentsList()
    const link = (name: string) => within(list).getByRole('link', { name: new RegExp(`^${name}`) })
    await waitFor(() => expect(link('loop-now-main')).toHaveAttribute('data-tone', 'fresh'))
    expect(link('loop-now-main').querySelector('[data-row-name]')).toHaveClass('font-semibold')
    expect(link('loop-now-web')).toHaveAttribute('data-tone', 'failed')
    expect(link('loop-now-web')).toHaveAccessibleName(/Not finished: Out of quota/)
    expect(link('loop-now-web').querySelector('[data-dot]')).toHaveClass('bg-red-text')
    state.agents = state.agents.map((agent) => ({ ...agent, activity: { ...agent.activity, unseen: false } }))
    await client.invalidateQueries({ queryKey: ['agents'] })
    await waitFor(() => expect(link('loop-now-main')).toHaveAttribute('data-tone', 'rest'))
    expect(link('loop-now-main').querySelector('[data-dot]')).toBeNull()
    expect(link('loop-now-main').querySelector('[data-row-name]')).not.toHaveClass('font-semibold')
  })

  it('the face has its color while the Agent works and is gray otherwise, whichever one is shown', async () => {
    const works = { busy: true, activity: makeActivity({ state: 'busy' }) }
    const rests = { busy: false, activity: makeActivity({ state: 'done', at, text: 'Merged.' }) }
    const waits = { busy: false, activity: makeActivity({ state: 'waiting', kind: 'question', at }) }
    const { state, client } = setup({ path: `/p/${project.name}/agents/${main.id}/chat`, agents: [{ ...toListItem(main), ...rests }, { ...toListItem(web), ...works }] })
    await findProjectAgentsList()
    const link = (name: string) => within(sidebar()).getByRole('link', { name: new RegExp(`^${name}`) })
    const face = (name: string) => link(name).querySelector('[data-agent-face]')
    expect(link('loop-now-main')).toHaveAttribute('aria-current', 'page')
    expect(face('loop-now-main')).toHaveClass('grayscale')
    expect(face('loop-now-web')).not.toHaveClass('grayscale')
    state.agents = [{ ...toListItem(main), ...works }, { ...toListItem(web), ...waits }]
    await client.invalidateQueries({ queryKey: ['agents'] })
    await waitFor(() => expect(face('loop-now-main')).not.toHaveClass('grayscale'))
    expect(face('loop-now-web')).toHaveClass('grayscale')
  })

  it('work in tasks turns the rows of the tasks, not the Agent’s: its tooltip names every task it is in', async () => {
    const [seven, nine] = [makeTask(7, 'Pin notes'), makeTask(9, 'Share notes')]
    const agents = [{ ...toListItem(main), taskSteps: [makeTaskStep({ taskId: seven.id }), makeTaskStep({ taskId: nine.id, number: 9, stepTitle: 'Merge' })] }]
    setup({ agents, tasks: [seven, nine] })
    const link = await within(await findProjectAgentsList()).findByRole('link', { name: /^loop-now-main/ })
    expect(link).toHaveAttribute('data-tone', 'rest')
    expect(link.querySelector('[data-status-spinner]')).toBeNull()
    expect(link.querySelector('[data-agent-face]')).toHaveClass('grayscale')
    expect(link.querySelector('[data-agent-face]')).toHaveAttribute('data-mood', 'idle')
    expect(link).toHaveAttribute('title', 'loop-now-main\nManager\nNo messages yet\nWorking on #7: Review\nWorking on #9: Merge\nClaude Code')
    expect(link).toHaveAccessibleName('loop-now-main · Manager · No messages yet · Working on #7: Review · Working on #9: Merge · Claude Code')
    for (const name of [/^#7 Pin notes/, /^#9 Share notes/]) expect(await screen.findByRole('link', { name })).toHaveAttribute('data-tone', 'busy')
  })

  it('a reply not seen yet keeps its dot, and a reply being written its spinner, while the Agent works in a task', async () => {
    const taskSteps = [makeTaskStep()]
    const { state, client } = setup({ agents: [{ ...toListItem(main), taskSteps, activity: makeActivity({ state: 'done', at, text: 'Merged.', unseen: true }) }] })
    const link = await within(await findProjectAgentsList()).findByRole('link', { name: /^loop-now-main/ })
    expect(link).toHaveAttribute('data-tone', 'fresh')
    expect(link).toHaveAccessibleName(/New reply, not seen yet .+ · Merged\. · Working on #7: Review · /)
    state.agents = [{ ...toListItem(main), taskSteps, busy: true, activity: makeActivity({ state: 'busy', at }) }]
    await client.invalidateQueries({ queryKey: ['agents'] })
    await waitFor(() => expect(link).toHaveAttribute('data-tone', 'busy'))
    expect(link).toHaveAccessibleName('loop-now-main · Manager · Working · Thinking · Working on #7: Review · Claude Code')
    expect(link.querySelector('[data-agent-face]')).not.toHaveClass('grayscale')
  })

  it('a message to the person that was not read marks the row as new, with its first line', async () => {
    const note = makeInboxMessage({ from: agentParty(main), to: consoleParty, text: 'The release is out', whenBusy: null })
    const link = await row({}, {}, [note])
    await waitFor(() => expect(link).toHaveAttribute('data-tone', 'fresh'))
    expect(link).toHaveAttribute('title', expect.stringMatching(/^loop-now-main\nManager\n.+\nThe release is out\nClaude Code$/))
  })
})

describe('Rows of tasks', () => {
  it('come before the Agents, open the task, and say who does which step and how far it is', async () => {
    const task = makeTask(7, 'The new left side', { currentAgentId: web.id, currentNodes: [{ nodeRunId: 'n1', stepId: 'build', stepTitle: 'Build', agentId: web.id, branch: null }], steps: [{ id: 'plan', state: 'done' }, { id: 'build', state: 'current' }, { id: 'check', state: 'todo' }] })
    const { user, router } = setup({ tasks: [task] })
    const list = await screen.findByRole('list', { name: `Active tasks of ${project.name}` })
    const link = within(list).getByRole('link', { name: /^#7 The new left side/ })
    await waitFor(() => expect(link).toHaveAccessibleName(/loop-now-web: Build · 1 of 3 steps done$/))
    expect(link).toHaveTextContent('1/3')
    expect(link.querySelector('[data-step-ring]')).toHaveAttribute('data-step-ring', '1/3')
    expect(list.compareDocumentPosition(await findProjectAgentsList()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await user.click(link)
    expect(router.state.location.pathname).toBe(`/p/${project.name}/tasks/${task.id}`)
  })

  it('the ring shows the steps a task is at as soon as it works, also in its first one or without any; not while it is stuck', async () => {
    const steps = (...states: Schemas['TaskSummaryStep']['state'][]) => states.map((state, index) => ({ id: `s${index}`, state }))
    setup({ tasks: [
      makeTask(1, 'First step', { steps: steps('current', 'todo', 'todo', 'todo') }),
      makeTask(2, 'In a fork', { steps: steps('done', 'current', 'current', 'todo') }),
      makeTask(3, 'Preparing', { status: 'preparing', steps: [] }),
      makeTask(4, 'Stuck', { status: 'blocked', steps: steps('done', 'current') }),
    ] })
    const list = await screen.findByRole('list', { name: `Active tasks of ${project.name}` })
    const ring = (number: number) => {
      const svg = within(list).getByRole('link', { name: new RegExp(`^#${number} `) }).querySelector('[data-step-ring]')!
      const whole = 2 * Math.PI * Number(svg.querySelector('circle')!.getAttribute('r'))
      return ['done', 'current'].map((part) => {
        const arc = svg.querySelector(`[data-arc="${part}"]`)
        return arc && [Number(arc.getAttribute('stroke-dashoffset')) / -whole, Number(arc.getAttribute('stroke-dasharray')!.split(' ')[0]) / whole].map((share) => Math.abs(Math.round(share * 100) / 100))
      })
    }
    // Where each arc starts, and how long it is.
    expect(ring(1)).toEqual([null, [0, 0.25]])
    expect(ring(2)).toEqual([[0, 0.25], [0.25, 0.5]])
    expect(ring(3)).toEqual([null, [0, 1]])
    expect(ring(4)).toEqual([[0, 0.5], null])
  })

  it('one that waits for the person has an amber dot in the place of its steps', async () => {
    const task = makeTask(7, 'The new left side', { status: 'waiting', currentAgentId: web.id, currentNodes: [{ nodeRunId: 'n1', stepId: 'review', stepTitle: 'Review', agentId: web.id, branch: null }], steps: [{ id: 'plan', state: 'done' }, { id: 'review', state: 'current' }] })
    const asks = { ...toListItem(web), taskSteps: [makeTaskStep({ taskId: task.id, waiting: true })] }
    setup({ tasks: [task], agents: [toListItem(main), asks], messages: [ask('How many?', ['3'], web, { taskId: task.id, nodeRunId: 'n1', runtimeId: 'r1' })] })
    const link = await screen.findByRole('link', { name: /^#7 The new left side/ })
    await waitFor(() => expect(link).toHaveAttribute('data-tone', 'wait'))
    // Its Agent's conversation has nothing to answer.
    const agent = await within(await findProjectAgentsList()).findByRole('link', { name: /^loop-now-web/ })
    expect(agent).toHaveAttribute('data-tone', 'rest')
    expect(agent).toHaveAccessibleName(/Waits for you in #7: Review/)
    expect(link).toHaveAccessibleName(/Review waits for you/)
    expect(link.querySelector('[data-dot]')).toHaveClass('bg-attention-dot')
    expect(link).not.toHaveTextContent('1/2')
    expect(within(await waitingList()).getByRole('button', { name: /^How many\? · .* · #7 The new left side/ })).toBeInTheDocument()
  })

  it('a blocked one says that it is stuck, never that it was not seen: opening a task does not change that', async () => {
    const task = makeTask(7, 'The new left side', { status: 'blocked', reason: 'Could not merge' })
    setup({ tasks: [task], path: `/p/${project.name}/tasks/${makeTask(7, '').id}` })
    const link = await screen.findByRole('link', { name: /^#7 The new left side/ })
    expect(link).toHaveAttribute('data-tone', 'failed')
    expect(link).toHaveAccessibleName(expect.stringMatching(/^#7 The new left side · Blocked · Created: .+ · Could not merge/))
    expect(link).not.toHaveAccessibleName(expect.stringContaining('seen'))
    expect(link).toHaveAttribute('title', expect.stringMatching(/^#7 The new left side\nBlocked · Created: .+\nCould not merge\n/))
  })

  it('the time is when it was created, and is called that whatever the task does', async () => {
    setup({ tasks: [makeTask(1, 'Runs'), makeTask(2, 'Waits', { status: 'waiting' }), makeTask(3, 'Stuck', { status: 'blocked' })] })
    const list = await screen.findByRole('list', { name: `Active tasks of ${project.name}` })
    const names = within(list).getAllByRole('link', { name: /^#\d/ }).map((link) => link.getAttribute('aria-label')!)
    expect(names.map((name) => name.split(' · ')[1])).toEqual(['Working', 'Waiting', 'Blocked'])
    for (const name of names) expect(name).toMatch(/ · Created: /)
    expect(names[2].match(/Blocked/g)).toHaveLength(1) // without a reason the line says the same: read once
  })

  it('show five; the rest is a link to the project’s tasks', async () => {
    setup({ tasks: Array.from({ length: 7 }, (_, i) => makeTask(i + 1, `Task ${i + 1}`)) })
    const list = await screen.findByRole('list', { name: `Active tasks of ${project.name}` })
    expect(within(list).getAllByRole('link', { name: /^#\d/ })).toHaveLength(5)
    expect(within(list).getByRole('link', { name: '2 more tasks' })).toHaveAttribute('href', `/p/${project.name}/tasks`)
  })

  it('the link to the rest says when one of them is stuck', async () => {
    setup({ tasks: Array.from({ length: 7 }, (_, i) => makeTask(i + 1, `Task ${i + 1}`, i === 6 ? { status: 'blocked' } : {})) })
    const more = await screen.findByRole('link', { name: '2 more tasks · Blocked' })
    expect(more.querySelector('[data-dot="failed"]')).toBeInTheDocument()
  })

  it('the row of the task that is shown comes into view once the tasks are there, and stays there while Agents above it still come in', async () => {
    let brought = 0
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      if (this.textContent.startsWith('#7')) brought++
    }
    onTestFinished(() => void delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView)
    const hold = () => {
      let release = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      return { held, release }
    }
    const [tasks, above] = [hold(), hold()]
    const first = makeProject({ name: 'first', agentCount: 1 })
    const task = makeTask(7, 'The new left side')
    const { user } = setup({
      tasks: [task],
      projects: [first, project],
      expanded: [first.id, project.id],
      path: `/p/${project.name}/tasks/${task.id}`,
      handlers: [
        http.get(apiUrl('/tasks'), async () => void (await tasks.held)),
        http.get(apiUrl(`/projects/${first.id}/agents`), async () => {
          await above.held
          return HttpResponse.json({ agents: [toListItem(makeAgent({ name: 'above' }))] })
        }),
      ],
    })
    await findProjectAgentsList()
    expect(brought).toBe(0)
    tasks.release()
    await waitFor(() => expect(brought).toBeGreaterThan(0))
    const early = brought
    above.release()
    await within(sidebar()).findByRole('link', { name: /^above/ })
    await waitFor(() => expect(brought).toBeGreaterThan(early))
    // Everything is there: now the tree is the person's to scroll.
    const settled = brought
    await user.click(within(sidebar()).getByRole('button', { name: 'Collapse first' }))
    expect(brought).toBe(settled)
  })

  it('fold on their own, stay folded next time, and still say that one of them waits or is stuck', async () => {
    const { user, state, client, unmount } = setup({ tasks: [makeTask(1, 'Runs'), makeTask(2, 'Stuck', { status: 'blocked' })] })
    const list = `Active tasks of ${project.name}`
    const fold = await screen.findByRole('button', { name: new RegExp(`^${list}`) })
    expect(fold).toHaveAttribute('aria-expanded', 'true')
    expect(fold).toHaveAccessibleName(`${list} · 2`)
    await user.click(fold)
    expect(fold).toHaveAttribute('aria-expanded', 'false')
    expect(fold).toHaveAccessibleName(`${list} · 2 · Blocked`)
    expect(fold.querySelector('[data-dot="failed"]')).not.toBeNull()
    expect(screen.queryByRole('list', { name: list })).toBeNull()
    expect(await findProjectAgentsList()).toBeInTheDocument() // the project's Agents stay

    state.tasks = [makeTask(1, 'Runs')]
    await client.invalidateQueries()
    await waitFor(() => expect(fold).toHaveAccessibleName(`${list} · 1`))
    expect(fold.querySelector('[data-dot]')).toBeNull()

    expect(JSON.parse(window.localStorage.getItem(SIDEBAR_FOLDED_TASKS_KEY)!)).toEqual([project.id])
    unmount()
    setup({ tasks: [makeTask(1, 'Runs')] })
    const again = await screen.findByRole('button', { name: new RegExp(`^${list}`) })
    expect(again).toHaveAttribute('aria-expanded', 'false')
    await user.click(again)
    expect(within(screen.getByRole('list', { name: list })).getByRole('link', { name: /^#1 Runs/ })).toBeInTheDocument()
  })

  it('the project’s own row is marked while the task that is shown is folded away', async () => {
    window.localStorage.setItem(SIDEBAR_FOLDED_TASKS_KEY, JSON.stringify([project.id]))
    const task = makeTask(7, 'The new left side')
    const { user } = setup({ tasks: [task], path: `/p/${project.name}/tasks/${task.id}` })
    const heading = await within(sidebar()).findByRole('link', { name: project.name })
    await waitFor(() => expect(heading).toHaveAttribute('aria-current', 'page'))
    await user.click(await screen.findByRole('button', { name: /^Active tasks of/ }))
    await waitFor(() => expect(heading).not.toHaveAttribute('aria-current'))
    expect(screen.getByRole('link', { name: /^#7 The new left side/ })).toHaveAttribute('aria-current', 'page')
  })
})

describe('Tasks of a project on a phone', () => {
  const name = `Active tasks of ${project.name}`
  const openDrawer = async ({ open = false, ...options }: Parameters<typeof setup>[0] & { open?: boolean } = {}) => {
    actAsPhone()
    if (open) window.localStorage.setItem(PHONE_OPEN_TASKS_KEY, JSON.stringify([project.id]))
    const view = setup(options)
    return { ...view, drawer: await openPhoneDrawer(view.user) }
  }
  const fold = (drawer: HTMLElement) => within(drawer).findByRole('button', { name: new RegExp(`^${name}`) })
  const agents = (drawer: HTMLElement) => within(drawer).findByRole('list', { name: `Agents in ${project.name}` })
  const comesBefore = (first: HTMLElement, second: HTMLElement) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)

  it('take one line above its Agents; opened, they are open the next time too', async () => {
    const { user, unmount, drawer } = await openDrawer({ tasks: [makeTask(1, 'Runs'), makeTask(2, 'Waits', { status: 'waiting' })] })
    const line = await fold(drawer)
    expect(line).toHaveAttribute('aria-expanded', 'false')
    expect(line).toHaveAccessibleName(`${name} · 2`)
    expect(line).toHaveClass('h-11')
    expect(within(drawer).queryByRole('list', { name })).toBeNull()
    expect(comesBefore(line, await agents(drawer))).toBe(true)
    await user.click(line)
    const list = within(drawer).getByRole('list', { name })
    expect(comesBefore(line, list) && comesBefore(list, await agents(drawer))).toBe(true)
    // The computer, where they start open, keeps what is folded there for itself.
    expect(window.localStorage.getItem(SIDEBAR_FOLDED_TASKS_KEY)).toBeNull()
    unmount()
    const again = await openDrawer({ tasks: [makeTask(1, 'Runs')] })
    expect(await fold(again.drawer)).toHaveAttribute('aria-expanded', 'true')
    await again.user.click(await fold(again.drawer))
    expect(within(again.drawer).queryByRole('list', { name })).toBeNull()
  })

  it('have the ring, the name and the status they have on a computer; a tap opens the task and closes the drawer', async () => {
    const task = makeTask(7, 'The new left side', { currentAgentId: web.id, currentNodes: [{ nodeRunId: 'n1', stepId: 'build', stepTitle: 'Build', agentId: web.id, branch: null }], steps: [{ id: 'plan', state: 'done' }, { id: 'build', state: 'current' }, { id: 'check', state: 'todo' }] })
    const stuck = makeTask(8, 'Stuck', { status: 'blocked', reason: 'Could not merge' })
    const { user, router, drawer } = await openDrawer({ open: true, tasks: [task, stuck] })
    const link = await within(drawer).findByRole('link', { name: /^#7 The new left side/ })
    expect(link).toHaveClass('h-11')
    expect(link).toHaveTextContent(/^#7 The new left side1\/3$/)
    expect(link.querySelector('[data-step-ring]')).toHaveAttribute('data-step-ring', '1/3')
    expect(link).toHaveAttribute('data-tone', 'busy')
    await waitFor(() => expect(link).toHaveAccessibleName(/^#7 The new left side · Working · Created: .+ · loop-now-web: Build · 1 of 3 steps done$/))
    const other = within(drawer).getByRole('link', { name: /^#8 Stuck · Blocked · Created: .+ · Could not merge/ })
    expect(other.querySelector('[data-dot]')).toHaveClass('bg-red-text')
    await user.click(link)
    expect(router.state.location.pathname).toBe(`/p/${project.name}/tasks/${task.id}`)
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull())
  })

  it('are five and a link to the rest, which says when one of them is stuck', async () => {
    const { user, router, drawer } = await openDrawer({ open: true, tasks: Array.from({ length: 7 }, (_, i) => makeTask(i + 1, `Task ${i + 1}`, i === 6 ? { status: 'blocked' } : {})) })
    const list = await within(drawer).findByRole('list', { name })
    expect(within(list).getAllByRole('link', { name: /^#\d/ })).toHaveLength(5)
    const more = within(list).getByRole('link', { name: '2 more tasks · Blocked' })
    expect(more).toHaveClass('h-11')
    expect(more.querySelector('[data-dot="failed"]')).not.toBeNull()
    await user.click(more)
    expect(router.state.location.pathname).toBe(`/p/${project.name}/tasks`)
  })

  it('folded, the line still says that one of them waits for the person or is stuck', async () => {
    const task = makeTask(7, 'Asks', { status: 'waiting' })
    const { user, state, client, inbox, drawer } = await openDrawer({
      tasks: [task, makeTask(8, 'Stuck', { status: 'blocked' })],
      messages: [ask('How many?', ['3'], web, { taskId: task.id, nodeRunId: 'n1', runtimeId: 'r1' })],
    })
    const line = await fold(drawer)
    await waitFor(() => expect(line).toHaveAccessibleName(`${name} · 2 · Waits for you`))
    expect(line.querySelector('[data-dot="wait"]')).not.toBeNull()
    inbox.messages.length = 0
    await client.invalidateQueries()
    await waitFor(() => expect(line).toHaveAccessibleName(`${name} · 2 · Blocked`))
    state.tasks = [makeTask(7, 'Asks')]
    await client.invalidateQueries()
    await waitFor(() => expect(line).toHaveAccessibleName(`${name} · 1`))
    expect(line.querySelector('[data-dot]')).toBeNull()
    // Opened, each row says it for itself.
    state.tasks = [makeTask(8, 'Stuck', { status: 'blocked' })]
    await client.invalidateQueries()
    await waitFor(() => expect(line.querySelector('[data-dot="failed"]')).not.toBeNull())
    await user.click(line)
    expect(line.querySelector('[data-dot]')).toBeNull()
  })

  it('are away while the person searches, and without a task there is no line', async () => {
    const { user, state, client, drawer } = await openDrawer({ open: true, tasks: [makeTask(1, 'Runs')] })
    await fold(drawer)
    await user.type(within(drawer).getByRole('searchbox'), 'loop')
    await waitFor(() => expect(within(drawer).queryByRole('list', { name })).toBeNull())
    expect(await agents(drawer)).toBeInTheDocument()
    expect(within(drawer).queryByRole('button', { name: new RegExp(`^${name}`) })).toBeNull()
    await user.clear(within(drawer).getByRole('searchbox'))
    expect(await fold(drawer)).toBeInTheDocument()
    state.tasks = []
    await client.invalidateQueries()
    await waitFor(() => expect(within(drawer).queryByRole('button', { name: new RegExp(`^${name}`) })).toBeNull())
    expect(await agents(drawer)).toBeInTheDocument()
  })

  it('leave the mark on the project’s own row while the task that is shown is folded away', async () => {
    const task = makeTask(7, 'The new left side')
    const { user, drawer } = await openDrawer({ tasks: [task], path: `/p/${project.name}/tasks/${task.id}` })
    const heading = within(drawer).getByRole('link', { name: project.name })
    const line = await fold(drawer)
    expect(heading).toHaveAttribute('aria-current', 'page')
    await user.click(line)
    expect(within(drawer).getByRole('link', { name: /^#7 The new left side/ })).toHaveAttribute('aria-current', 'page')
    expect(heading).not.toHaveAttribute('aria-current')
  })

  it('never come in above Agents that are already there; when they cannot be had, the Agents are there alone', async () => {
    let fail = () => {}
    const held = new Promise<Response>((resolve) => (fail = () => resolve(HttpResponse.json(errorBody('internal_error'), { status: 500 }))))
    const { client, drawer } = await openDrawer({ tasks: [makeTask(1, 'Runs')], handlers: [http.get(apiUrl('/tasks'), () => held, { once: true })] })
    await waitFor(() => expect(client.getQueryState(['agents', project.id])?.status).toBe('success'))
    expect(within(drawer).queryByRole('list', { name: `Agents in ${project.name}` })).toBeNull()
    fail()
    expect(await agents(drawer)).toBeInTheDocument()
    expect(within(drawer).queryByRole('button', { name: new RegExp(`^${name}`) })).toBeNull()
  })
})

describe('Projects under each other', () => {
  it('an open one stands right under a folded one; only what comes after an open one keeps a little distance', async () => {
    const names = ['folded-1', 'open-1', 'folded-2', 'open-2', 'open-3']
    const projects = names.map((name) => makeProject({ name }))
    setup({
      projects,
      expanded: projects.filter((one) => one.name.startsWith('open')).map((one) => one.id),
      handlers: projects.map((one) => http.get(apiUrl(`/projects/${one.id}/agents`), () => HttpResponse.json({ agents: [] }))),
    })
    const list = await within(sidebar()).findByRole('list', { name: 'Projects' })
    await waitFor(() => expect(list.querySelectorAll(':scope > li')).toHaveLength(5))
    const items = [...list.querySelectorAll(':scope > li')]
    expect(items.map((item) => /(?:^| )pt-(\d+)/.exec(item.className)?.[1] ?? '0')).toEqual(['0', '0', '2', '0', '2'])
  })
})

describe('A folded project', () => {
  it('shows how many Agents it has and an amber dot while something in it waits', async () => {
    const other = makeProject({ name: 'quiet', agentCount: 4 })
    const question = ask('Release today?', ['Yes'])
    setup({ projects: [project, other], expanded: [], handlers: [http.get(apiUrl('/inbox/pending'), () => HttpResponse.json({ questions: [{ message: question, projectId: project.id }], unread: [], agents: [], tasks: [], unreadTotal: 1 }))] })
    const list = await within(sidebar()).findByRole('list', { name: 'Projects' })
    const [mine, quiet] = within(list).getAllByRole('listitem')
    expect(within(mine).getByTitle('2 Agents')).toHaveTextContent(/^2$/)
    await waitFor(() => expect(within(mine).getByText('Something in it waits for you')).toBeInTheDocument())
    expect(quiet.querySelector('[data-project-waits]')).toBeNull()
    expect(within(quiet).getByTitle('4 Agents')).toHaveTextContent(/^4$/)
  })
})

describe('What waits for the person', () => {
  it('stands above the list, which scrolls without it: three rows and the rest behind one', async () => {
    const { user } = setup({ messages: Array.from({ length: 6 }, (_, i) => ask(`Question ${i + 1}?`, [])) })
    const list = await waitingList()
    const tree = document.querySelector('[data-sidebar-scroll]')!
    expect(tree).toContainElement(await findProjectAgentsList())
    expect(tree).not.toContainElement(list)
    expect(list.compareDocumentPosition(tree) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(list).getAllByRole('button')).toHaveLength(3)
    // Both lines may be cut off in a narrow left side.
    expect(within(list).getAllByRole('button')[0]).toHaveAttribute('title', expect.stringMatching(/^Question \d\?\n.*loop-now-main.*\n/))
    expect(screen.getByRole('heading', { name: /6 things wait for you/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '3 more' }))
    expect(within(list).getAllByRole('button')).toHaveLength(6)
    await user.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(within(list).getAllByRole('button')).toHaveLength(3)
  })

  it('three things need no button for the rest', async () => {
    setup({ messages: [ask('First?', []), ask('Second?', []), ask('Third?', [])] })
    expect(within(await waitingList()).getAllByRole('button')).toHaveLength(3)
    expect(screen.queryByRole('button', { name: /\d more$/ })).toBeNull()
  })

  it('no block while nothing waits', async () => {
    setup()
    await findProjectAgentsList()
    expect(document.querySelector('[data-waiting]')).toBeNull()
  })

  it('a click opens its card beside the page, which stays; an option answers it, the card closes and the row goes', async () => {
    const question = ask('Release today?', ['Yes', 'Tomorrow'])
    const { user, inbox, router } = setup({ messages: [question] })
    const rowButton = within(await waitingList()).getByRole('button', { name: /^Release today\?/ })
    await user.click(rowButton)
    expect(rowButton).toHaveAttribute('aria-expanded', 'true')
    expect(router.state.location.pathname).toBe('/skills')
    await user.click(await within(card()).findByRole('button', { name: /Tomorrow/ }))
    await waitFor(() => expect(inbox.sent).toEqual([{ optionId: '2', whenBusy: 'queue', replyTo: question.id }]))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.querySelector('[data-waiting]')).toBeNull()
  })

  it('⌘J opens the first and then the next; Escape and a click outside close the card', async () => {
    const { user } = setup({ messages: [ask('First?', []), ask('Second?', [])] })
    const rows = within(await waitingList()).getAllByRole('button').map((button) => button.getAttribute('data-waiting-row'))
    const openId = () => card().getAttribute('data-waiting-card')
    await press(user)
    expect(openId()).toBe(rows[0])
    await press(user)
    expect(openId()).toBe(rows[1])
    await press(user)
    expect(openId()).toBe(rows[0])
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    await press(user)
    await user.click(document.querySelector('main')!)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('number keys pick an option, but not while a text field has the focus', async () => {
    const question = ask('Release today?', ['Yes', 'Tomorrow'])
    const { user, inbox } = setup({ messages: [question] })
    await waitingList()
    await press(user)
    const field = await within(card()).findByRole('textbox', { name: 'Or write your own answer' })
    await user.type(field, '2 days later')
    expect(inbox.sent).toEqual([])
    expect(field).toHaveValue('2 days later')
    await user.clear(field)
    card().focus()
    await user.keyboard('2')
    await waitFor(() => expect(inbox.sent).toEqual([{ optionId: '2', whenBusy: 'queue', replyTo: question.id }]))
  })

  it('an answer in own words is kept when the card is closed, and when sending fails', async () => {
    const question = ask('Which name?', [])
    let fail = true
    const { user, inbox } = setup({ messages: [question], handlers: [http.post(apiUrl(`/inbox/messages/${question.id}/reply`), () => (fail ? HttpResponse.json(errorBody('internal_error', 'The database is locked'), { status: 500 }) : undefined))] })
    await waitingList()
    await press(user)
    await user.type(await within(card()).findByRole('textbox', { name: 'Write your answer' }), 'left-side')
    await user.keyboard('{Escape}')
    await press(user)
    const field = await within(card()).findByRole('textbox', { name: 'Write your answer' })
    expect(field).toHaveValue('left-side')
    await user.type(field, '{Enter}')
    expect(await within(card()).findByRole('alert')).toBeInTheDocument()
    expect(field).toHaveValue('left-side')
    fail = false
    await user.type(field, '{Enter}')
    await waitFor(() => expect(inbox.sent).toEqual([{ text: 'left-side', whenBusy: 'queue', replyTo: question.id }]))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('answered in another window while the card is open: it closes and says how', async () => {
    const question = ask('Release today?', ['Yes', 'Tomorrow'])
    const { user, inbox, client } = setup({ messages: [question] })
    await waitingList()
    await press(user)
    await within(card()).findByRole('button', { name: /Yes/ })
    const stored = inbox.messages.find(({ id }) => id === question.id)!
    stored.question = { ...stored.question!, state: 'answered', answer: { messageId: 'a', optionId: '1', optionLabel: 'Yes', textPreview: 'Yes', by: consoleParty, at: question.createdAt } }
    await client.invalidateQueries({ queryKey: ['inbox'] })
    await client.invalidateQueries()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('Already answered elsewhere: Yes.')).toBeInTheDocument()
  })
})

describe('A message to the person that asks nothing', () => {
  const note = (text: string, over: Partial<Message> = {}) => makeInboxMessage({ from: agentParty(main), to: consoleParty, text, whenBusy: null, ...over })
  const inStep = { taskId: makeTask(7, '').id, nodeRunId: 'n1', runtimeId: 'r1' } as NonNullable<Message['task']>
  const task = makeTask(7, 'Refunds')
  const capability = (state: { canSend: boolean }) =>
    http.get(apiUrl(`/tasks/${task.id}/nodes/n1/message-capability`), () =>
      HttpResponse.json({ taskId: task.id, nodeRunId: 'n1', agentId: main.id, runtimeId: 'r1', canSend: state.canSend, reason: state.canSend ? null : 'The node history is read-only.', handlingHint: state.canSend ? null : 'Keep the draft.' }),
    )
  const detail = http.get(apiUrl(`/tasks/${task.id}`), () => HttpResponse.json({ ...makeTaskDetail(project.id, project.name), task }))
  const field = () => within(card()).findByRole('textbox', { name: 'Write back' })
  const rowOf = (message: Message) => document.querySelector(`[data-waiting-row="${message.id}"]`)
  const gotIt = (user: ReturnType<typeof userEvent.setup>) => within(card()).findByRole('button', { name: 'Got it' }).then((button) => user.click(button))

  it('stands after the questions, which come first however old they are; the number and ⌘J count both', async () => {
    const messages = [ask('First question?', []), ask('Second question?', []), note('Note one'), note('Note two'), note('Note three')]
    const { user } = setup({ messages })
    expect(await screen.findByRole('heading', { name: /5 things wait for you/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '2 more' }))
    const rows = within(await waitingList()).getAllByRole('button')
    expect(rows.map((row) => row.getAttribute('title')!.split('\n').slice(0, 2))).toEqual([
      ['Second question?', 'loop-now-main'],
      ['First question?', 'loop-now-main'],
      ['Note three', 'loop-now-main wrote to you'],
      ['Note two', 'loop-now-main wrote to you'],
      ['Note one', 'loop-now-main wrote to you'],
    ])
    const seen: (string | null)[] = []
    for (let i = 0; i < 5; i++) {
      await press(user)
      seen.push(card().getAttribute('data-waiting-card'))
    }
    expect(seen).toEqual(rows.map((row) => row.getAttribute('data-waiting-row')))
  })

  describe('that names files of its Agent', () => {
    const files = (prefix: string) => [
      http.get(apiUrl(`${prefix}/content`), () => new HttpResponse(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), { headers: { 'Content-Type': 'image/png' } })),
      http.head(apiUrl(`${prefix}/raw/*`), () => new HttpResponse(null, { status: 200, headers: { 'Content-Length': '2048' } })),
    ]
    const agentFiles = files(`/agents/${main.id}/folder`)

    it.each([
      ['an Agent', note('![The overview](pic.png)\n\n[Report](report.html)'), agentFiles, `/agents/${main.id}/folder/raw/report.html`],
      ['a step', note('![The overview](pic.png)\n\n[Report](report.html)', { task: inStep }), files(`/tasks/${task.id}/nodes/n1/folder`), `/tasks/${task.id}/nodes/n1/folder/raw/report.html`],
      ['a question', ask('![The overview](pic.png)\n\n[Report](report.html)', ['Yes', 'No']), agentFiles, `/agents/${main.id}/folder/raw/report.html`],
    ])('from %s: the picture shows and the link opens the file in a new tab', async (_, message, handlers, raw) => {
      const { user } = setup({ messages: [message], tasks: [task], handlers: [...handlers, detail, capability({ canSend: true })] })
      await waitingList()
      await press(user)
      expect(await within(card()).findByRole('img', { name: 'The overview' })).toBeInTheDocument()
      const link = await within(card()).findByRole('link', { name: 'Report' })
      expect(link).toHaveAttribute('target', '_blank')
      expect(new URL(link.getAttribute('href')!, window.location.href).pathname).toMatch(new RegExp(`${raw}$`))
    })

    // A text file has a viewer in the panel; 1300 px leave room for the panel beside the page, 950 px do not.
    const inWindow = async (width: number, text = '[Notes](notes.md)') => {
      setWindowWidth(width)
      const message = note(text)
      const view = setup({ path: `/p/${project.name}/agents/${web.id}/chat`, messages: [message], handlers: [http.get(apiUrl(`/agents/${main.id}/folder/raw/*`), () => new HttpResponse('# Notes', { headers: { 'Content-Type': 'text/plain' } })), ...agentFiles] })
      await waitingList()
      await press(view.user)
      return { ...view, message }
    }

    it('where the file lies over the page, the card closes when it opens one; the message still waits', async () => {
      const { user, message, inbox } = await inWindow(950)
      await user.click(await within(card()).findByRole('link', { name: 'Notes' }))
      expect(await screen.findByRole('region', { name: 'Side panel' })).toBeInTheDocument()
      expect(document.querySelector('[data-waiting-card]')).toBeNull()
      expect(rowOf(message)).toBeInTheDocument()
      expect(inbox.messages.find(({ id }) => id === message.id)!.readAt).toBeNull()
    })

    it('where the file stands beside the page, the card stays', async () => {
      const { user, message } = await inWindow(1300)
      await user.click(await within(card()).findByRole('link', { name: 'Notes' }))
      expect(await screen.findByRole('region', { name: 'Side panel' })).toBeInTheDocument()
      expect(document.querySelector('[data-waiting-card]')).toBeInTheDocument()
      expect(rowOf(message)).toBeInTheDocument()
    })

    it('a picture seen large lies over the card: closing it, or a click in it, leaves the card open', async () => {
      const { user } = setup({ messages: [note('![The overview](pic.png)')], handlers: agentFiles })
      await waitingList()
      await press(user)
      const cardOf = () => document.querySelector('[data-waiting-card]')
      const picture = () => document.querySelector('[data-slot="dialog-content"]')
      await user.click(await within(card()).findByRole('img', { name: 'The overview' }))
      await waitFor(() => expect(picture()).toBeInTheDocument())
      await user.click(picture()!)
      expect(cardOf()).toBeInTheDocument()
      await user.keyboard('{Escape}')
      await waitFor(() => expect(picture()).toBeNull())
      expect(cardOf()).toBeInTheDocument()
      await user.keyboard('{Escape}')
      expect(cardOf()).toBeNull()
    })
  })

  it.each(['The page is at https://example.com/report', 'Written to /Users/me/site/index.html'])('one short line with an address or a path stands under the title, where it can be opened: %s', async (words) => {
    const { user } = setup({ messages: [note(words)] })
    await waitingList()
    await press(user)
    expect(await within(card()).findByRole('heading', { name: 'loop-now-main wrote to you' })).toBeInTheDocument()
    expect(card()).toHaveTextContent(words)
  })

  it('its card shows all of it; closing the card loses nothing, “Got it” marks it read and the row goes', async () => {
    const message = note('**Refund** checked\n\n- the page answers 404\n- the last line')
    const { user, inbox } = setup({ messages: [message] })
    await waitingList()
    await press(user)
    expect(await within(card()).findByText('the last line')).toBeInTheDocument()
    expect(within(card()).getByRole('heading', { name: 'loop-now-main wrote to you' })).toBeInTheDocument()
    expect(within(card()).getAllByText(/loop-now-main/)).toHaveLength(1)
    await user.keyboard('{Escape}')
    await press(user)
    await user.click(document.querySelector('main')!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(rowOf(message)).toBeInTheDocument()
    expect(inbox.readMessages).toEqual([])
    await press(user)
    await gotIt(user)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(inbox.readMessages).toEqual([message.id])
    expect(document.querySelector('[data-waiting]')).toBeNull()
  })

  it('a short plain one is the title itself; it opens its conversation', async () => {
    const { user, router } = setup({ messages: [note('The release is out')] })
    await waitingList()
    await press(user)
    expect(await within(card()).findByRole('heading', { name: 'The release is out' })).toBeInTheDocument()
    await user.click(await within(card()).findByRole('button', { name: 'Open chat' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${project.name}/agents/${main.id}/chat`))
  })

  it('a line written back is a reply to it, sent once however often Enter is pressed; the row goes', async () => {
    const message = note('The release is out')
    const { user, inbox } = setup({ messages: [message] })
    await waitingList()
    await press(user)
    await user.type(await field(), 'Thanks, tell the others{Enter}{Enter}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(inbox.sent).toEqual([{ text: 'Thanks, tell the others', whenBusy: 'queue', replyTo: message.id }])
    expect(inbox.readMessages).toEqual([message.id])
    expect(rowOf(message)).toBeNull()
  })

  it('sent, but it could not be marked read: it says that it is sent and is not sent again, also after the card was closed', async () => {
    const message = note('The release is out')
    let fail = true
    const { user, inbox } = setup({ messages: [message], handlers: [http.post(apiUrl(`/inbox/messages/${message.id}/read`), () => (fail ? HttpResponse.json(errorBody('internal_error'), { status: 500 }) : undefined))] })
    await waitingList()
    await press(user)
    await user.type(await field(), 'Thanks{Enter}')
    expect(await within(card()).findByText('Sent: Thanks')).toBeInTheDocument()
    expect(within(card()).queryByRole('textbox')).toBeNull()
    await user.keyboard('{Escape}')
    await press(user)
    expect(await within(card()).findByText('Sent: Thanks')).toBeInTheDocument()
    await gotIt(user)
    expect(await within(card()).findByRole('alert')).toBeInTheDocument()
    fail = false
    await gotIt(user)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(inbox.sent).toHaveLength(1)
  })

  it('an answer that is still on its way does not close the card opened meanwhile', async () => {
    const [older, newer] = [note('Older'), note('Newer')]
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const { user, inbox } = setup({ messages: [older, newer], handlers: [http.post(apiUrl(`/inbox/messages/${newer.id}/reply`), () => held.then(() => undefined))] })
    await waitingList()
    await press(user)
    await user.type(await field(), 'Thanks{Enter}')
    await press(user)
    expect(card()).toHaveAttribute('data-waiting-card', older.id)
    release()
    await waitFor(() => expect(inbox.readMessages).toEqual([newer.id]))
    await waitFor(() => expect(rowOf(newer)).toBeNull())
    expect(card()).toHaveAttribute('data-waiting-card', older.id)
  })

  it('from a step that still runs: names the task, takes a line back and opens the step', async () => {
    const message = note('Checked', { task: inStep })
    const { user, inbox, router } = setup({ tasks: [task], messages: [message], handlers: [capability({ canSend: true }), detail] })
    expect(await within(await waitingList()).findByRole('button', { name: /^Checked · loop-now-main wrote to you · #7 Refunds · / })).toBeInTheDocument()
    await press(user)
    await user.type(await field(), 'Go on{Enter}')
    await waitFor(() => expect(inbox.sent).toEqual([{ text: 'Go on', whenBusy: 'queue', replyTo: message.id }]))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(router.state.location.pathname).toBe('/skills')
  })

  it('from a step that has ended, in a task that is no longer listed: still names the task, no field', async () => {
    const { user } = setup({ messages: [note('Checked', { task: inStep })], handlers: [capability({ canSend: false }), detail] })
    expect(await within(await waitingList()).findByRole('button', { name: /loop-now-main wrote to you · #7 Refunds/ })).toBeInTheDocument()
    await press(user)
    expect(await within(card()).findByRole('button', { name: 'Open task' })).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(within(card()).queryByRole('textbox')).toBeNull()
  })

  it('the step ends while one types: nothing is sent, the text stays and the reason is there in words', async () => {
    const state = { canSend: true }
    const { user, inbox } = setup({ tasks: [task], messages: [note('Checked', { task: inStep })], handlers: [capability(state), detail] })
    await waitingList()
    await press(user)
    await user.type(await field(), 'Go on')
    state.canSend = false
    await user.keyboard('{Enter}')
    expect(await within(card()).findByText(/^This step takes no messages now/)).toBeInTheDocument()
    expect(await field()).toHaveValue('Go on')
    expect(inbox.sent).toEqual([])
  })

  it('refused by the server at the last moment: the same, and it can be tried again', async () => {
    const message = note('Checked', { task: inStep })
    const { user } = setup({ tasks: [task], messages: [message], handlers: [capability({ canSend: true }), detail, http.post(apiUrl(`/inbox/messages/${message.id}/reply`), () => HttpResponse.json(errorBody('task_conflict'), { status: 409 }))] })
    await waitingList()
    await press(user)
    await user.type(await field(), 'Go on{Enter}')
    expect(await within(card()).findByText(/^This step takes no messages now/)).toBeInTheDocument()
    expect(await field()).toHaveValue('Go on')
    expect(await field()).not.toHaveAttribute('readonly')
  })

  it('read in another window while its card is open: the row goes, the card stays, and “Got it” only closes it', async () => {
    const message = note('First line\n\nThe rest of it')
    const { user, inbox, client } = setup({ messages: [message] })
    await waitingList()
    await press(user)
    await within(card()).findByText('The rest of it')
    inbox.messages[0].readAt = '2026-10-12T09:00:00Z'
    await client.invalidateQueries()
    await waitFor(() => expect(document.querySelector('[data-waiting]')).toBeNull())
    expect(within(card()).getByText('The rest of it')).toBeInTheDocument()
    await gotIt(user)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(inbox.readMessages).toEqual([])
    expect(document.querySelector('[data-toasts]')?.textContent ?? '').toBe('')
  })

  it('a question that ends while its card is open closes it, also when the server then lists it as unread', async () => {
    const question = ask('Release today?', ['Yes'])
    const { user, inbox, client } = setup({ messages: [question] })
    await waitingList()
    await press(user)
    await within(card()).findByRole('button', { name: /Yes/ })
    inbox.messages[0].question = { ...inbox.messages[0].question!, state: 'expired' }
    await client.invalidateQueries()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('an approval whose reply was stopped waits for nobody and is not listed, though it is unread', async () => {
    const ended = note('Permission request (in a reply, command): Run npm publish', { question: { kind: 'permission', permissionRequestId: 'p1', options: [], expiresAt: '2099-01-01T00:00:00Z', state: 'expired', answer: null } })
    const pending = pendingOf([note('Stopped, as you said')], () => project.id)
    pending.unread.push({ message: summaryOf(ended), projectId: project.id })
    setup({ handlers: [http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pending))] })
    expect(within(await waitingList()).getAllByRole('button')).toHaveLength(1)
    expect(rowOf(ended)).toBeNull()
  })

  it('from outside: an identity can be answered and opened, the platform only read; the account has no mark', async () => {
    const identity = makeIdentity({ name: 'ci-bot' })
    const platform = { ...consoleParty, kind: 'platform' as const, address: '@platform', name: 'Platform' }
    const messages = [note('Your question expired', { from: platform, notice: { type: 'question_expired', reason: 'deadline' } as unknown as Message['notice'] }), note('Build failed', { from: externalParty(identity) })]
    const { user } = setup({ messages })
    const list = await waitingList()
    expect(within(list).getByRole('button', { name: /^Build failed · ci-bot wrote to you/ })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: /^Your question expired · Platform wrote to you/ })).toBeInTheDocument()
    expect(userMenuButton()).toHaveAccessibleName(/^Account and settings: [^·]*$/)
    await press(user)
    expect(await field()).toBeInTheDocument()
    expect(within(card()).getByRole('button', { name: 'Open chat' })).toBeInTheDocument()
    await press(user)
    expect(await within(card()).findByRole('button', { name: 'Got it' })).toBeInTheDocument()
    expect(within(card()).queryByRole('textbox')).toBeNull()
    expect(within(card()).queryByRole('button', { name: /^Open/ })).toBeNull()
  })

  it('from outside: a path is text, a page of the console opens behind the card, which closes', async () => {
    const message = note(`The build is done.\n\n[Report](report.html) · [Notes](/Users/me/notes.md) · [Tasks](/p/${project.name}/tasks)`, { from: externalParty(makeIdentity({ name: 'ci-bot' })) })
    const { user, router } = setup({ messages: [message] })
    await waitingList()
    await press(user)
    const link = await within(card()).findByRole('link', { name: 'Tasks' })
    expect(within(card()).getAllByRole('link')).toEqual([link])
    expect(within(card()).getByText('Notes')).toHaveAttribute('title', '/Users/me/notes.md')
    await user.click(link)
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${project.name}/tasks`))
    expect(document.querySelector('[data-waiting-card]')).toBeNull()
    expect(rowOf(message)).toBeInTheDocument()
  })

  it('one that arrives on the page it stands on is read there: the block does not come and go; not seen there, it comes after a while', async () => {
    const { inbox, client } = setup({ path: `/p/${project.name}/agents/${main.id}/chat` })
    await screen.findByRole('log')
    let shown = 0
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-waiting]')) shown++
    })
    observer.observe(document.body, { childList: true, subtree: true })
    onTestFinished(() => observer.disconnect())
    const seen = inbox.receive(note('Seen at once'))
    await client.invalidateQueries()
    const item = await waitFor(() => {
      const el = document.querySelector(`[data-console-message-id="${seen.id}"]`)
      if (!el) throw new Error('not there yet')
      return el
    })
    FakeIntersectionObserver.trigger(item, true)
    await waitFor(() => expect(inbox.readMessages).toEqual([seen.id]))
    const missed = inbox.receive(note('Further down'))
    await client.invalidateQueries()
    await waitFor(() => expect(document.querySelector(`[data-console-message-id="${missed.id}"]`)).not.toBeNull())
    expect(shown).toBe(0)
    await waitFor(() => expect(rowOf(missed)).toBeInTheDocument(), { timeout: 3000 })
    expect(rowOf(seen)).toBeNull()
  })
})

describe('“Needs you” on the overview and on a project’s page', () => {
  const strip = () => screen.queryByRole('region', { name: 'Needs you' })
  const note = () => makeInboxMessage({ from: agentParty(main), to: consoleParty, text: 'The release is out', whenBusy: null })
  const pages = ['/', `/p/${project.name}`]
  const handler = (message: Message) => http.get(apiUrl('/inbox/pending'), () => HttpResponse.json({ questions: [], unread: [{ message, projectId: project.id }], byAgent: [], byTask: [] }))
  const ready = () => waitFor(() => expect(document.querySelector('main h1, main h2')).toBeInTheDocument())

  it.each(pages)('is not drawn beside the left side, which lists the same; folded away with ⌘B it is there (%s)', async (path) => {
    const { user } = setup({ path, handlers: [handler(note())] })
    await waitingList()
    await ready()
    expect(strip()).toBeNull()
    await user.keyboard('{Meta>}b{/Meta}')
    expect(await screen.findByRole('region', { name: 'Needs you' })).toBeInTheDocument()
    await user.keyboard('{Meta>}b{/Meta}')
    await waitFor(() => expect(strip()).toBeNull())
  })

  it.each(pages)('is there in a narrow window, whose left side is a drawer (%s)', async (path) => {
    const resize = resizableWindow(1200)
    setup({ path, handlers: [handler(note())] })
    await waitingList()
    await ready()
    expect(strip()).toBeNull()
    resize(800)
    expect(await screen.findByRole('region', { name: 'Needs you' })).toBeInTheDocument()
  })
})

describe('Approving on the card', () => {
  const request = makePermissionRequest({ agentId: main.id, title: 'Run git push origin main', detail: 'git push origin main --force-with-lease' })
  const asked = () =>
    makeInboxMessage({ from: agentParty(main), to: consoleParty, whenBusy: null, text: 'Permission request (in a reply, command): Run git push origin main\nAnswer it in the console.', question: { kind: 'permission', permissionRequestId: request.id, options: [], expiresAt: '2099-01-01T00:00:00Z', state: 'open', answer: null } })
  const open = async (reply: (body: Schemas['PermissionAnswer']) => Response = (body) => HttpResponse.json({ ...request, state: body.decision === 'reject' ? 'rejected' : 'approved', reason: body.reason ?? null, answeredAt: '2026-10-12T08:01:00Z' })) => {
    const answers: Schemas['PermissionAnswer'][] = []
    const view = setup({
      messages: [asked()],
      handlers: [
        http.get(apiUrl(`/agents/${main.id}/status`), () => HttpResponse.json(makeStatus(main.id, { permissionRequests: [request] }))),
        http.post(apiUrl(`/permission-requests/${request.id}/answer`), async ({ request: sent }) => {
          const body = (await sent.json()) as Schemas['PermissionAnswer']
          answers.push(body)
          return reply(body)
        }),
      ],
    })
    expect(within(await waitingList()).getByRole('button', { name: /^Run a command · loop-now-main · git push origin main/ })).toBeInTheDocument()
    await press(view.user)
    await within(card()).findByRole('button', { name: 'Approve' })
    return { ...view, answers }
  }

  it('opens a runtime question as a question and sends a numbered choice', async () => {
    const answers: unknown[] = []
    const message = makeInboxMessage({ ...asked(), text: 'Permission request (in a reply, question): Which color?', preview: 'Permission request (in a reply, question): Which color?' })
    const runtime: Schemas['PermissionRequest'] = { ...request, kind: 'question', question: { questions: [{ id: 'q', question: 'Which color?', multiSelect: false, allowOther: true, options: [{ id: 'b', label: 'Blue' }] }] } }
    const { user } = setup({
      messages: [message],
      handlers: [
        http.get(apiUrl(`/agents/${main.id}/status`), () => HttpResponse.json(makeStatus(main.id, { permissionRequests: [runtime] }))),
        http.post(apiUrl(`/permission-requests/${request.id}/answer`), async ({ request: sent }) => {
          answers.push(await sent.json())
          return HttpResponse.json({ ...runtime, state: 'approved' })
        }),
      ],
    })
    expect(await waitingList()).toHaveTextContent('Asks you')
    await press(user)
    await within(card()).findByText('Skip')
    await user.keyboard('1')
    await waitFor(() => expect(answers).toEqual([{ decision: 'approve', answers: [{ id: 'q', selected: ['b'] }] }]))
  })

  it('shows the command in full; Enter and Space on the opened card approve nothing, the button does', async () => {
    const { user, answers } = await open()
    expect(within(card()).getByText('git push origin main --force-with-lease')).toBeInTheDocument()
    expect(card()).not.toHaveTextContent('Run git push') // the title only says the command again
    expect(card()).toHaveFocus()
    await user.keyboard('{Enter} 1')
    expect(answers).toEqual([])
    await user.click(within(card()).getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(answers).toEqual([{ decision: 'approve' }]))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('a text sent, or typed before Reject is pressed, goes with the rejection', async () => {
    const { user, answers } = await open()
    const field = within(card()).getByRole('textbox', { name: 'Not this? Tell it what to do instead' })
    await user.type(field, 'Open a pull request')
    expect(within(card()).getByText('Sending rejects it and tells the Agent this')).toBeInTheDocument()
    await user.click(within(card()).getByRole('button', { name: 'Reject' }))
    await waitFor(() => expect(answers).toEqual([{ decision: 'reject', reason: 'Open a pull request' }]))
  })

  it('a failed answer keeps the card and says why; one answered elsewhere closes it and says how', async () => {
    let elsewhere = false
    const { user } = await open(() =>
      elsewhere
        ? HttpResponse.json(errorBody('permission_request_answered', 'Already answered.', { details: { request: { ...request, state: 'rejected', answeredAt: '2026-10-12T08:01:00Z' } } }), { status: 409 })
        : HttpResponse.json(errorBody('internal_error', 'The database is locked'), { status: 500 }),
    )
    await user.click(within(card()).getByRole('button', { name: 'Approve' }))
    expect(await within(card()).findByRole('alert')).toBeInTheDocument()
    elsewhere = true
    await user.click(within(card()).getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('Already answered elsewhere: Rejected.')).toBeInTheDocument()
  })
})

describe('New', () => {
  it('writes to the project’s Manager with the cursor in the message box', async () => {
    const { user, router } = setup({ path: `/p/${project.name}/settings` })
    await findProjectAgentsList()
    await user.click(within(sidebar()).getByRole('button', { name: /^New…/ }))
    const items = within(await screen.findByRole('menu')).getAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual([`Message loop-now-mainManager of ${project.name}`, `New AgentIn ${project.name}`, 'New project'])
    await user.click(items[0])
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${project.name}/agents/${main.id}/chat`))
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus())
  })

  it('⌘N opens it in the desktop app only; a browser keeps the key', async () => {
    const { user, unmount } = setup()
    await findProjectAgentsList()
    await user.keyboard('{Meta>}n{/Meta}')
    expect(screen.queryByRole('menu')).toBeNull()
    unmount()

    window.loopNowDesktop = { platform: 'darwin', onNavigate: () => () => {} } as unknown as typeof window.loopNowDesktop
    onTestFinished(() => {
      delete window.loopNowDesktop
    })
    setup()
    await findProjectAgentsList()
    await user.keyboard('{Meta>}n{/Meta}')
    expect(await screen.findByRole('menuitem', { name: 'New project' })).toBeInTheDocument()
  })
})

describe('The account and the palette', () => {
  it('⌘K finds a task by its number and opens it', async () => {
    const { user, router } = setup({ tasks: [makeTask(7, 'The new left side'), makeTask(8, 'Faces')] })
    await findProjectAgentsList()
    await user.keyboard('{Meta>}k{/Meta}')
    const palette = await screen.findByRole('dialog', { name: 'Command palette' })
    await user.type(within(palette).getByRole('combobox'), 'left side')
    await user.click(await within(palette).findByRole('option', { name: /#7 The new left side/ }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${project.name}/tasks/${makeTask(7, '').id}`))
  })
})

describe('A reply is seen', () => {
  const run = { id: '00000000-0000-7000-8000-00000000aa01' }
  const openChat = async (focused: boolean) => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(focused)
    onTestFinished(() => void vi.restoreAllMocks())
    const seen: unknown[] = []
    const done = makeRun({ id: run.id })
    setup({
      path: `/p/${project.name}/agents/${main.id}/chat`,
      agents: [{ ...toListItem(main), activity: makeActivity({ state: 'done', at: '2026-10-12T08:00:00Z', text: 'Merged.', runId: run.id, unseen: true }) }],
      handlers: [
        http.get(apiUrl(`/agents/${main.id}/messages`), () => HttpResponse.json(makeMessagePage([makeMessage({ text: 'Merge it', run: done }), makeMessage({ role: 'assistant', text: 'Merged.', run: done })]))),
        http.post(apiUrl(`/agents/${main.id}/seen`), async ({ request }) => {
          seen.push(await request.json())
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await within(await screen.findByRole('log')).findByText('Merged.')
    return { seen, link: () => within(sidebar()).getByRole('link', { name: /^loop-now-main/ }) }
  }

  it('once its conversation is open in the focused window: the server is told once and the green mark goes', async () => {
    const { seen, link } = await openChat(true)
    await waitFor(() => expect(seen).toEqual([{ runId: run.id }]))
    await waitFor(() => expect(link()).toHaveAttribute('data-tone', 'rest'))
  })

  it('not while the window is in the background; coming back to it counts', async () => {
    const { seen, link } = await openChat(false)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(seen).toEqual([])
    expect(link()).toHaveAttribute('data-tone', 'fresh')
    vi.mocked(document.hasFocus).mockReturnValue(true)
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(seen).toEqual([{ runId: run.id }]))
  })

  it('not while the panel lies over the conversation; putting it away counts', async () => {
    setWindowWidth(1600)
    const { seen } = await openChat(false)
    const press = async (name: string) => userEvent.click(await screen.findByRole('button', { name }))
    await openInPanel(userEvent.setup(), 'Config')
    await press('Fill area')
    vi.mocked(document.hasFocus).mockReturnValue(true)
    window.dispatchEvent(new Event('focus'))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(seen).toEqual([])
    await press('Hide side panel')
    await waitFor(() => expect(seen).toEqual([{ runId: run.id }]))
  })
})
