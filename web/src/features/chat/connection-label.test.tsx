import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import { useOwnEventStreams } from '@/api/events'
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
const stream = `agent:${agent.id}`

function setup() {
  server.use(
    http.get(apiUrl('/context'), () => HttpResponse.json(context)),
    http.get(agentsUrl, () => HttpResponse.json({ agents: [toListItem(agent)] })),
    http.get(apiUrl(`/agents/${agent.id}`), () => HttpResponse.json(agent)),
    http.get(apiUrl(`/agents/${agent.id}/status`), () => HttpResponse.json(makeStatus(agent.id))),
    http.get(apiUrl(`/agents/${agent.id}/messages`), () => HttpResponse.json(makeMessagePage([]))),
  )
}

// The GET /events connection that now carries the Agent's stream (the newest one does: a change of the set opens a new one).
async function carrier() {
  return waitFor(
    () => {
      const found = FakeEventSource.instances.findLast((source) => new URL(source.url).searchParams.getAll('stream').includes(stream))
      if (!found || found.readyState === FakeEventSource.CLOSED) throw new Error('No open connection carries the Agent stream')
      return found
    },
    { timeout: SET_CHANGE_MS * 20 },
  )
}

let seq = 100
// The server's side: it accepts the connection and sends the Agent stream's event.
async function serve(event: string, data: unknown) {
  const source = await carrier()
  await act(async () => {
    if (source.readyState !== FakeEventSource.OPEN) source.open()
    const id = `${++seq}-0`
    source.emit('event', { stream, id, event, data }, `${stream}=${id}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

const snapshot = () => ({ status: makeStatus(agent.id), currentText: null, queuedRuns: [], queueItems: [] })
const label = (text: string) => screen.queryByText(text)

describe('the connection label next to the message box', () => {
  it('goes away once events flow, also after the chat mounts again on the same Agent, and shows reconnecting only on a real drop', async () => {
    setup()
    const user = userEvent.setup()
    renderRoutes(routes, defaultAgentPath(agent.id, 'chat'))
    await screen.findByRole('log')
    expect(label('Connecting…')).toBeInTheDocument()
    await serve('snapshot', snapshot())
    await waitFor(() => expect(label('Connecting…')).toBeNull())

    // A click on the Agent the chat already shows: its link leads to the Agent's address, which sends on to the chat, so the
    // chat unmounts and mounts again at once, and its stream leaves and comes back within one change of the set.
    const row = screen.getAllByRole('link').find((link) => link.getAttribute('aria-current') === 'page' && link.textContent?.includes(agent.name))
    expect(row).toBeDefined()
    await user.click(row!)
    await act(() => new Promise((resolve) => setTimeout(resolve, SET_CHANGE_MS * 3)))
    await serve('snapshot', snapshot())
    await serve('run.updated', { run: makeRun({ status: 'running', endedAt: null }) })
    await waitFor(() => expect(label('Connecting…')).toBeNull())
    expect(label('Connection lost, reconnecting…')).toBeNull()

    // A real drop: reconnecting until the browser's reconnect opens again.
    const source = await carrier()
    act(() => source.interrupt())
    expect(await screen.findByText('Connection lost, reconnecting…')).toBeInTheDocument()
    act(() => source.open())
    await waitFor(() => expect(label('Connection lost, reconnecting…')).toBeNull())
    expect(label('Connecting…')).toBeNull()
  })
})
