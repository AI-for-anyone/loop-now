import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import { connectAgentEvents, useOwnEventStreams } from '@/api/events'
import { SET_CHANGE_MS } from '@/api/shared-events/transport'
import { agentsUrl, apiUrl, context, defaultAgentPath, makeAgent, makeMessagePage, makeRun, makeStatus, toListItem } from '@/test/api'
import { FakeEventSource } from '@/test/fake-event-source'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'

// The connection label next to the message box, with the streams going the way they do in the console: every stream of the tab
// over one GET /events connection (the hub runs in the page here, as jsdom has no shared worker).

beforeAll(() => useOwnEventStreams(false))
afterAll(() => useOwnEventStreams(true))

const agent = makeAgent()
const other = makeAgent({ name: 'reviewer' })

function setup() {
  server.use(
    http.get(apiUrl('/context'), () => HttpResponse.json(context)),
    http.get(agentsUrl, () => HttpResponse.json({ agents: [toListItem(agent), toListItem(other)] })),
    ...[agent, other].flatMap((a) => [
      http.get(apiUrl(`/agents/${a.id}`), () => HttpResponse.json(a)),
      http.get(apiUrl(`/agents/${a.id}/status`), () => HttpResponse.json(makeStatus(a.id))),
      http.get(apiUrl(`/agents/${a.id}/messages`), () => HttpResponse.json(makeMessagePage([]))),
    ]),
  )
}

// The GET /events connection that now carries an Agent's stream (the newest one does: a change of the set opens a new one).
async function carrier(agentId: string) {
  return waitFor(
    () => {
      const found = FakeEventSource.instances.findLast((source) => new URL(source.url).searchParams.getAll('stream').includes(`agent:${agentId}`))
      if (!found || found.readyState === FakeEventSource.CLOSED) throw new Error('No open connection carries the Agent stream')
      return found
    },
    { timeout: SET_CHANGE_MS * 20 },
  )
}

let seq = 100
// The server's side: it accepts the connection and sends an event of the Agent's stream.
async function serve(agentId: string, event: string, data: unknown) {
  const source = await carrier(agentId)
  await act(async () => {
    if (source.readyState !== FakeEventSource.OPEN) source.open()
    const id = `${++seq}-0`
    const stream = `agent:${agentId}`
    source.emit('event', { stream, id, event, data }, `${stream}=${id}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

const snapshot = (agentId: string) => ({ status: makeStatus(agentId), currentText: null, queuedRuns: [], queueItems: [] })
const label = (text: string) => screen.queryByText(text)
const sidebarRow = (name: string) => screen.getAllByRole('link').find((link) => link.closest('li') && link.textContent?.includes(name))
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, SET_CHANGE_MS * 3)))

describe('the connection label next to the message box', () => {
  it('goes away once events flow, also after the chat mounts again on the same Agent, and shows reconnecting only on a real drop', async () => {
    setup()
    const user = userEvent.setup()
    renderRoutes(routes, defaultAgentPath(agent.id, 'chat'))
    await screen.findByRole('log')
    expect(label('Connecting…')).toBeInTheDocument()
    await serve(agent.id, 'snapshot', snapshot(agent.id))
    await waitFor(() => expect(label('Connecting…')).toBeNull())

    // A click on the Agent the chat already shows: its link leads to the Agent's address, which sends on to the chat, so the
    // chat unmounts and mounts again at once, and its stream leaves and comes back within one change of the set.
    const row = sidebarRow(agent.name)
    expect(row?.getAttribute('aria-current')).toBe('page')
    await user.click(row!)
    await settle()
    await serve(agent.id, 'snapshot', snapshot(agent.id))
    await serve(agent.id, 'run.updated', { run: makeRun({ status: 'running', endedAt: null }) })
    await waitFor(() => expect(label('Connecting…')).toBeNull())
    expect(label('Connection lost, reconnecting…')).toBeNull()

    // A real drop: reconnecting until the browser's reconnect opens again.
    const source = await carrier(agent.id)
    act(() => source.interrupt())
    expect(await screen.findByText('Connection lost, reconnecting…')).toBeInTheDocument()
    act(() => source.open())
    await waitFor(() => expect(label('Connection lost, reconnecting…')).toBeNull())
    expect(label('Connecting…')).toBeNull()
  })

  it('switching to an Agent whose stream is already open elsewhere (another tab) shows no label, without a new connection opening', async () => {
    setup()
    const user = userEvent.setup()
    renderRoutes(routes, defaultAgentPath(agent.id, 'chat'))
    await screen.findByRole('log')
    await serve(agent.id, 'snapshot', snapshot(agent.id))
    await waitFor(() => expect(label('Connecting…')).toBeNull())
    // Another tab shows the other Agent: its stream is open on the shared connection.
    const closeOther = connectAgentEvents({ agentId: other.id, onEvent: () => {}, onState: () => {}, onClosed: async () => true })
    await settle()
    await serve(other.id, 'snapshot', snapshot(other.id))
    const opened = FakeEventSource.instances.length

    await user.click(sidebarRow(other.name)!)
    await screen.findByRole('heading', { name: other.name })
    await waitFor(() => expect(label('Connecting…')).toBeNull())
    expect(label('Connection lost, reconnecting…')).toBeNull()
    // The chat page left the first Agent's stream: that is the only change of the set.
    await settle()
    expect(FakeEventSource.instances.length).toBeLessThanOrEqual(opened + 1)
    expect(FakeEventSource.latest().readyState).not.toBe(FakeEventSource.CLOSED)
    closeOther()
  })
})
