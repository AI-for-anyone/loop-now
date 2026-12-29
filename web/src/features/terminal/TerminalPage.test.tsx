import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useEffect, useRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { routes } from '@/app/routes'
import { apiUrl, context, defaultAgentPath, makeAgent } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers, openInPanel, panel, setWindowWidth, sidebar } from '@/test/shell'
import type { TerminalStatus } from './TerminalView'

// The screen itself (xterm) cannot draw in jsdom: a stand-in shows which terminal it is and lets a test set its connection state.
const statusSetters = new Map<string, (status: TerminalStatus) => void>()
vi.mock('./TerminalView', () => ({
  TerminalView: ({ terminal, active, takesFocus, onStatus }: { terminal: Schemas['Terminal']; active: boolean; takesFocus: () => boolean; onStatus: (status: TerminalStatus) => void }) => {
    statusSetters.set(terminal.id, onStatus)
    const shell = useRef<HTMLTextAreaElement>(null)
    // As the real one: once it is the chosen terminal.
    useEffect(() => {
      if (active && takesFocus()) shell.current?.focus()
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active])
    return <textarea ref={shell} aria-label="shell" data-testid={`screen-${terminal.id}`} />
  },
}))

const make = (number: number, patch: Partial<Schemas['Terminal']> = {}): Schemas['Terminal'] => ({
  id: `01900000-0000-7000-8000-00000000000${number}`, number, name: null, title: null, state: 'running', createdAt: '2026-12-07T08:00:00Z',
  lastUsedAt: '2026-12-07T08:00:00Z', openedBy: { kind: 'computer', deviceId: null, deviceName: null }, viewers: 0, cols: 80, rows: 24,
  endedAt: null, endReason: null, exitCode: null, ...patch,
})

function terminalServer(terminals: Schemas['Terminal'][], access: Schemas['TerminalAccess'] = { allowed: true, reason: null }) {
  let list = [...terminals]
  const created: Schemas['TerminalCreate'][] = []
  const closed: string[] = []
  const renamed: unknown[] = []
  server.use(
    ...baseHandlers([]),
    http.get(apiUrl('/terminal-access'), () => HttpResponse.json(access)),
    http.get(apiUrl('/terminals'), () => HttpResponse.json({ terminals: list, max: 2 })),
    http.post(apiUrl('/terminals'), async ({ request }) => {
      created.push((await request.json().catch(() => ({}))) as Schemas['TerminalCreate'])
      const terminal = make(list.length + 1)
      list = [...list, terminal]
      return HttpResponse.json(terminal, { status: 201 })
    }),
    http.patch(apiUrl('/terminals/:terminalId'), async ({ params, request }) => {
      const body = (await request.json()) as { name: string | null }
      renamed.push(body)
      list = list.map((item) => (item.id === params.terminalId ? { ...item, name: body.name } : item))
      return HttpResponse.json(list.find((item) => item.id === params.terminalId))
    }),
    http.delete(apiUrl('/terminals/:terminalId'), ({ params }) => {
      closed.push(String(params.terminalId))
      list = list.filter((item) => item.id !== params.terminalId)
      return new HttpResponse(null, { status: 204 })
    }),
  )
  return { created, closed, renamed }
}

beforeEach(() => statusSetters.clear())

describe('Terminal page', () => {
  it('also opens beside a conversation, where the address stays that of the conversation', async () => {
    const calls = terminalServer([make(1, { name: 'build' }), make(2, { name: 'logs' })])
    const agent = makeAgent({ name: 'dev-helper' })
    server.use(...baseHandlers([agent]), http.get(apiUrl('/terminal-access'), () => HttpResponse.json({ allowed: true, reason: null })))
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, defaultAgentPath(agent.id, 'chat'))
    await openInPanel(user, 'Terminal')
    const side = within(panel())
    expect(await side.findByRole('tab', { name: 'build', selected: true })).toBeInTheDocument()
    await user.click(side.getByRole('tab', { name: 'logs' }))
    expect(side.getByRole('tab', { name: 'logs', selected: true })).toBeInTheDocument()
    expect(side.getByTestId('screen-01900000-0000-7000-8000-000000000002')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(defaultAgentPath(agent.id, 'chat'))
    expect(calls.created).toHaveLength(0)
  })

  it('beside a conversation the shell gets the cursor when its tab is opened, and not when one comes back to the Agent, which still shows the terminal that was chosen', async () => {
    setWindowWidth(1600)
    terminalServer([make(1, { name: 'build' }), make(2, { name: 'logs' })])
    const agents = [makeAgent({ name: 'dev-helper' }), makeAgent({ name: 'second' })]
    server.use(...baseHandlers(agents), http.get(apiUrl('/terminal-access'), () => HttpResponse.json({ allowed: true, reason: null })))
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, defaultAgentPath(agents[0].id, 'chat'))
    await openInPanel(user, 'Terminal')
    const shell = (number: number) => within(panel()).findByTestId(`screen-01900000-0000-7000-8000-00000000000${number}`)
    await waitFor(async () => expect(await shell(1)).toHaveFocus())
    await user.click(within(panel()).getByRole('tab', { name: 'logs' }))
    expect(await shell(2)).toHaveFocus()

    const row = (name: string) => within(sidebar()).getByRole('link', { name: new RegExp(`^${name}`) })
    await user.click(row('second'))
    await screen.findByRole('heading', { level: 1, name: 'second' })
    await user.click(row('dev-helper'))
    await shell(2)
    expect(row('dev-helper')).toHaveFocus()
    expect(within(panel()).getByRole('tab', { name: 'logs', selected: true })).toBeInTheDocument()

    await user.click(row('second'))
    await screen.findByRole('heading', { level: 1, name: 'second' })
    await act(() => router.navigate(defaultAgentPath(agents[0].id, 'chat'), { state: { focusMessage: true } }))
    await shell(2)
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus()
  })

  it('beside a conversation the first terminal gets the cursor, though its button is gone', async () => {
    terminalServer([])
    const agent = makeAgent({ name: 'dev-helper' })
    server.use(...baseHandlers([agent]), http.get(apiUrl('/terminal-access'), () => HttpResponse.json({ allowed: true, reason: null })))
    const user = userEvent.setup()
    renderRoutes(routes, defaultAgentPath(agent.id, 'chat'))
    await openInPanel(user, 'Terminal')
    await user.click(await within(panel()).findByRole('button', { name: 'Open a terminal' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'shell' })).toHaveFocus())
  })

  it('says why it cannot be used, with the way to turn it on here', async () => {
    terminalServer([], { allowed: false, reason: 'off' })
    renderRoutes(routes, '/terminal')
    const card = await screen.findByRole('region', { name: "The terminal can't be used here" })
    expect(card).toHaveTextContent('The terminal is off. Turn it on in Settings › Terminal')
    expect(within(card).getByRole('link', { name: 'Open Settings' })).toHaveAttribute('href', '/settings/terminal')
  })

  it('tells a device it is not allowed yet', async () => {
    terminalServer([], { allowed: false, reason: 'device_not_allowed' })
    server.use(http.get(apiUrl('/context'), () => HttpResponse.json({ ...context, door: 'remote' })))
    renderRoutes(routes, '/terminal')
    const card = await screen.findByRole('region', { name: "The terminal can't be used here" })
    expect(card).toHaveTextContent('allow it under Settings › Remote access › Paired devices on the computer')
    expect(within(card).queryByRole('link')).toBeNull()
  })

  it('opens the first terminal from the empty page', async () => {
    const calls = terminalServer([])
    const user = userEvent.setup()
    renderRoutes(routes, '/terminal')
    await user.click(await screen.findByRole('button', { name: 'Open a terminal' }))
    expect(await screen.findByRole('tab', { name: 'Terminal 1', selected: true })).toBeInTheDocument()
    expect(calls.created).toHaveLength(1)
    expect(screen.getByTestId('screen-01900000-0000-7000-8000-000000000001')).toBeInTheDocument()
  })

  it('shows tabs by name or title, renames, adds up to the limit and closes after asking', async () => {
    const calls = terminalServer([make(1, { title: 'vim notes.md' }), make(2, { name: 'build' })])
    const user = userEvent.setup()
    renderRoutes(routes, '/terminal')
    expect(await screen.findByRole('tab', { name: 'vim notes.md', selected: true })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'build' })).toHaveAttribute('aria-selected', 'false')
    // Two are running and the most is two.
    expect(screen.getByRole('button', { name: 'New terminal' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Rename vim notes.md' }))
    const input = screen.getByRole('textbox', { name: 'Terminal name' })
    await user.type(input, 'editor{Enter}')
    await waitFor(() => expect(calls.renamed).toEqual([{ name: 'editor' }]))
    expect(await screen.findByRole('tab', { name: 'editor' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Close build' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Close build?')
    await user.click(within(dialog).getByRole('button', { name: 'Close terminal' }))
    await waitFor(() => expect(calls.closed).toEqual(['01900000-0000-7000-8000-000000000002']))
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'build' })).toBeNull())
  })

  it('shows why a terminal ended and offers to close the tab or open a new one', async () => {
    const calls = terminalServer([make(1, { state: 'ended', endedAt: '2026-12-07T09:00:00Z', endReason: 'idle' })])
    const user = userEvent.setup()
    renderRoutes(routes, '/terminal')
    expect(await screen.findByText('Nobody was connected for 24 hours, so the terminal ended')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close this tab' }))
    await waitFor(() => expect(calls.closed).toEqual(['01900000-0000-7000-8000-000000000001']))
  })

  it('follows the connection: reconnecting, an exit code, and lost access', async () => {
    terminalServer([make(1)])
    renderRoutes(routes, '/terminal')
    const id = '01900000-0000-7000-8000-000000000001'
    await screen.findByTestId(`screen-${id}`)
    const set = (connection: TerminalStatus['connection']) => act(() => statusSetters.get(id)!({ connection, sizedElsewhere: false, truncated: false, viewers: 1 }))
    set({ kind: 'reconnecting' })
    expect(await screen.findByText('Connection lost, reconnecting…')).toBeInTheDocument()
    set({ kind: 'ended', reason: 'exited', exitCode: 3 })
    expect(await screen.findByText('The shell exited (exit code 3)')).toBeInTheDocument()
    set({ kind: 'lost' })
    expect(await screen.findByText('This device may no longer use the terminal.')).toBeInTheDocument()
  })
})
