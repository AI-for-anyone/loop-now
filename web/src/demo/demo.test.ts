import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { compareEventIds } from '@/api/event-ids'
import type { Schemas } from '@/api/client'

// The demo console's in-page API (loop-now.app/demo): every module keeps the sample world in memory, so each test loads a fresh
// copy of them.
async function load() {
  vi.resetModules()
  const api = await import('./api')
  const bus = await import('./bus')
  const world = await import('./world')
  const runs = await import('./runs')
  const { sample } = await import('./i18n')
  return { ...api, ...bus, ...world, ...runs, sample }
}

type Received = { stream: string; id: string; event: string; data: unknown }

// Opens GET /events on the demo's fake EventSource and records what it sends.
function open(EventSourceClass: new (url: string) => EventTarget, url: string) {
  const received: Received[] = []
  const source = new EventSourceClass(url)
  let failed = false
  source.addEventListener('error', () => {
    failed = true
  })
  source.addEventListener('event', (message) => received.push(JSON.parse((message as MessageEvent<string>).data) as Received))
  return { source, received, failed: () => failed }
}

const API = 'http://localhost:3000/demo/mock-api/v1'

async function body<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('demo API', () => {
  it('lets the person choose another monster, but no picture', async () => {
    const demo = await load()
    const none = new URLSearchParams()
    const list = async () => (await body<Schemas['AgentAvatarList']>(demo.handle('GET', '/agent-avatars', none, null))).avatars
    expect(await list()).toEqual([])
    const chosen = { agentId: demo.ids.builder, face: { kind: 'dragon', color: 'violet' }, picture: null }
    expect(await body(demo.handle('PUT', `/agents/${demo.ids.builder}/avatar`, none, { face: chosen.face }))).toEqual(chosen)
    expect(await list()).toEqual([chosen])
    demo.handle('PUT', `/agents/${demo.ids.builder}/avatar`, none, { face: null })
    expect(await list()).toEqual([])
    expect(demo.handle('PUT', `/agents/${demo.ids.builder}/avatar/picture`, none, 'bytes').status).toBe(403)
    expect(demo.handle('POST', '/agent-avatars/fetch', none, { url: 'https://example.com/a.png' }).status).toBe(403)
  })

  it('answers the sample project, its two Agents and builder waiting for an approval', async () => {
    const demo = await load()
    const projects = await body<{ projects: Schemas['Project'][] }>(demo.handle('GET', '/projects', new URLSearchParams(), null))
    expect(projects.projects.map((project) => project.name)).toEqual(['notes-app'])
    const agents = await body<{ agents: Schemas['AgentListItem'][] }>(demo.handle('GET', `/projects/${demo.ids.project}/agents`, new URLSearchParams(), null))
    expect(agents.agents.map((agent) => [agent.name, agent.busy])).toEqual([['builder', true], ['reviewer', false]])
    expect(agents.agents.map(({ activity }) => [activity.state, activity.kind])).toEqual([['waiting', 'approval'], ['done', null]])
    expect(agents.agents.map(({ taskSteps }) => taskSteps.map(({ number }) => number))).toEqual([[], [7]])
    const pending = await body<Schemas['InboxPending']>(demo.handle('GET', '/inbox/pending', new URLSearchParams(), null))
    expect(pending.questions.map(({ message }) => [message.from.name, message.question?.permissionRequestId])).toEqual([['builder', demo.ids.approval]])
    const status = await body<Schemas['AgentStatus']>(demo.handle('GET', `/agents/${demo.ids.builder}/status`, new URLSearchParams(), null))
    expect(status.permissionRequests.map((request) => [request.state, request.title])).toEqual([['pending', 'npm install marked']])
    const tasks = await body<Schemas['TaskListPage']>(demo.handle('GET', '/tasks', new URLSearchParams({ status: 'running' }), null))
    expect(tasks.tasks.map((task) => [task.number, task.currentStepId])).toEqual([[7, 'review']])
    expect(tasks.counts).toMatchObject({ running: 1, completed: 1 })
  })

  it('answers an unknown address as the server does, and refuses any other change as a demo', async () => {
    const demo = await load()
    const unknown = demo.handle('GET', '/no-such-thing', new URLSearchParams(), null)
    expect(unknown.status).toBe(404)
    expect(await body<Schemas['Error']>(unknown)).toMatchObject({ error: { code: 'not_found', details: { reason: 'unknown_endpoint' } } })
    const change = demo.handle('POST', '/projects', new URLSearchParams(), { name: 'x' })
    expect(change.status).toBe(403)
    expect(await body<Schemas['Error']>(change)).toMatchObject({ error: { code: 'forbidden', message: expect.stringContaining('Nothing here runs') } })
  })
})

describe('demo events', () => {
  it('starts every stream with its snapshot, with ids the console orders like the server’s', async () => {
    const demo = await load()
    const EventSourceClass = demo.fakeEventSourceClass(() => `${API}/events`, demo.snapshot)
    const { received } = open(EventSourceClass, `${API}/events?stream=agent:${demo.ids.builder}&stream=overview`)
    await vi.advanceTimersByTimeAsync(0)
    expect(received.map((item) => [item.stream, item.event])).toEqual([[`agent:${demo.ids.builder}`, 'snapshot'], ['overview', 'snapshot']])
    const snapshot = received[0].data as Schemas['SseSnapshot']
    expect(snapshot.currentText).toBe(demo.sample.builder.working)
    demo.publish('overview', 'agent.status', {})
    for (let i = 0; i < 9; i++) demo.publish('overview', 'agent.status', {})
    const ids = received.filter((item) => item.stream === 'overview').map((item) => item.id)
    for (let i = 1; i < ids.length; i++) expect(compareEventIds(ids[i - 1], ids[i])).toBe(-1)
  })

  it('opens nothing but its own GET /events', async () => {
    const demo = await load()
    const EventSourceClass = demo.fakeEventSourceClass(() => `${API}/events`, demo.snapshot)
    const stream = open(EventSourceClass, 'https://relay.loop-now.app/events?stream=inbox')
    await vi.advanceTimersByTimeAsync(0)
    expect(stream.failed()).toBe(true)
    expect(stream.received).toEqual([])
  })
})

describe('demo replies', () => {
  it('picks a canned answer by topic, and quotes anything else', async () => {
    const demo = await load()
    expect(demo.cannedReply('Hi! What can you do?')).toBe(demo.sample.replies.abilities)
    expect(demo.cannedReply('hello')).toBe(demo.sample.replies.hello)
    expect(demo.cannedReply('How do tasks work?')).toBe(demo.sample.replies.task)
    expect(demo.cannedReply('Fix the login bug')).toBe(demo.sample.replies.fallback('Fix the login bug'))
  })

  it('answers a message to an idle Agent bit by bit, then keeps the reply in the conversation', async () => {
    const demo = await load()
    const EventSourceClass = demo.fakeEventSourceClass(() => `${API}/events`, demo.snapshot)
    const { received } = open(EventSourceClass, `${API}/events?stream=agent:${demo.ids.reviewer}`)
    await vi.advanceTimersByTimeAsync(0)
    const sent = demo.handle('POST', `/agents/${demo.ids.reviewer}/messages`, new URLSearchParams(), { text: 'hello' })
    expect(sent.status).toBe(201)
    await vi.advanceTimersByTimeAsync(30_000)
    const events = received.map((item) => item.event)
    expect(events.slice(0, 3)).toEqual(['snapshot', 'message.created', 'run.updated'])
    expect(events.filter((event) => event === 'run.text').length).toBeGreaterThan(3)
    expect(events.at(-1)).toBe('run.ended')
    const ended = received.at(-1)!.data as Schemas['SseRunEnded']
    expect(ended.run.status).toBe('completed')
    expect(ended.message.text).toBe(demo.sample.replies.hello)
    const page = await body<Schemas['MessagePage']>(demo.handle('GET', `/agents/${demo.ids.reviewer}/messages`, new URLSearchParams(), null))
    expect(page.messages.slice(-2).map((message) => [message.role, message.text])).toEqual([['user', 'hello'], ['assistant', demo.sample.replies.hello]])
  })

  it('finishes builder’s waiting reply once the approval is answered, then answers what was queued meanwhile', async () => {
    const demo = await load()
    const EventSourceClass = demo.fakeEventSourceClass(() => `${API}/events`, demo.snapshot)
    const { received } = open(EventSourceClass, `${API}/events?stream=agent:${demo.ids.builder}`)
    await vi.advanceTimersByTimeAsync(0)
    demo.handle('POST', `/agents/${demo.ids.builder}/messages`, new URLSearchParams(), { text: 'Any news?' })
    expect(received.map((item) => item.event)).toContain('queue.updated')
    const answered = demo.handle('POST', `/permission-requests/${demo.ids.approval}/answer`, new URLSearchParams(), { decision: 'approve' })
    expect(await body<Schemas['PermissionRequest']>(answered)).toMatchObject({ state: 'approved' })
    await vi.advanceTimersByTimeAsync(60_000)
    const ends = received.filter((item) => item.event === 'run.ended').map((item) => (item.data as Schemas['SseRunEnded']).message.text)
    expect(ends).toEqual([demo.sample.builder.working + demo.sample.builder.approved, demo.sample.replies.fallback('Any news?')])
    const status = await body<Schemas['AgentStatus']>(demo.handle('GET', `/agents/${demo.ids.builder}/status`, new URLSearchParams(), null))
    expect(status).toMatchObject({ busy: false, currentRun: null, permissionRequests: [], queued: { normal: 0 } })
    const again = demo.handle('POST', `/permission-requests/${demo.ids.approval}/answer`, new URLSearchParams(), { decision: 'approve' })
    expect(again.status).toBe(409)
  })
})

describe('drawings', () => {
  it('there are none, and none can be made', async () => {
    const demo = await import('./api')
    expect(demo.snapshot('drawings')).toEqual({ drawings: [] })
    expect(await demo.handle('GET', '/drawings', new URLSearchParams(), null).json()).toEqual({ drawings: [] })
    expect(demo.handle('POST', '/projects/x/drawings', new URLSearchParams(), { name: 'x' }).ok).toBe(false)
  })
})

describe('installDemo', () => {
  it('answers the API in the page, refuses other sites and leaves no shared worker', async () => {
    vi.useRealTimers()
    vi.resetModules()
    const { installDemo } = await import('./install')
    const { config } = await import('@/config')
    const pageFiles = vi.fn(async () => new Response('file'))
    const target = { location: new URL('http://localhost:3000/demo/'), fetch: pageFiles, EventSource: null, WebSocket: null, SharedWorker: class {} } as unknown as typeof globalThis
    const apiBase = config.apiBase
    config.apiBase = '/demo/mock-api/v1'
    try {
      installDemo(target)
      const projects = await target.fetch('http://localhost:3000/demo/mock-api/v1/projects')
      expect(((await projects.json()) as { projects: unknown[] }).projects).toHaveLength(1)
      await expect(target.fetch('https://relay.loop-now.app/v1/app/hosts')).rejects.toThrow(TypeError)
      expect(pageFiles).not.toHaveBeenCalled()
      await target.fetch('http://localhost:3000/demo/favicon.svg')
      expect(pageFiles).toHaveBeenCalledTimes(1)
      expect(target.SharedWorker).toBeUndefined()
      expect(() => new target.WebSocket('wss://example.com')).toThrow()
    } finally {
      config.apiBase = apiBase
    }
  })
})
