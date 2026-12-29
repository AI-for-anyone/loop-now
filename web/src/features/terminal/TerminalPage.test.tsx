import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useEffect, useRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { routes } from '@/app/routes'
import { apiUrl, context, defaultAgentPath, errorBody, makeAgent } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { actAsPhone, baseHandlers, openInPanel, panel, setWindowWidth, sidebar } from '@/test/shell'
import type { TerminalStatus } from './TerminalView'

// The screen itself (xterm) cannot draw in jsdom: a stand-in shows which terminal it is and lets a test set its connection state.
const statusSetters = new Map<string, (status: TerminalStatus) => void>()
vi.mock('./TerminalView', () => ({
  TerminalView: ({ terminal, active, takesFocus, onStatus, handleRef }: { terminal: Schemas['Terminal']; active: boolean; takesFocus: () => boolean; onStatus: (status: TerminalStatus) => void; handleRef: (handle: { focus: () => void }) => void }) => {
    statusSetters.set(terminal.id, onStatus)
    const shell = useRef<HTMLTextAreaElement>(null)
    useEffect(() => handleRef({ focus: () => shell.current?.focus() }))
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
  lastUsedAt: '2026-12-07T08:00:00Z', openedBy: { kind: 'computer', deviceId: null, deviceName: null }, agentId: null, viewers: 0, cols: 80, rows: 24,
  endedAt: null, endReason: null, exitCode: null, ...patch,
})

function terminalServer(terminals: Schemas['Terminal'][], access: Schemas['TerminalAccess'] = { allowed: true, reason: null }) {
  let list = [...terminals]
  const created: Schemas['TerminalCreate'][] = []
  const closed: string[] = []
  const renamed: unknown[] = []
  const refuse: { code: Schemas['ErrorCode'] | null } = { code: null }
  const end = (id: string) => {
    list = list.map((item) => (item.id === id ? { ...item, state: 'ended', endReason: 'exited', exitCode: 0 } : item))
  }
  server.use(
    ...baseHandlers([]),
    http.get(apiUrl('/terminal-access'), () => HttpResponse.json(access)),
    http.get(apiUrl('/terminals'), () => HttpResponse.json({ terminals: list, max: 2 })),
    http.post(apiUrl('/terminals'), async ({ request }) => {
      created.push((await request.json().catch(() => ({}))) as Schemas['TerminalCreate'])
      const agentId = created.at(-1)?.agentId ?? null
      if (refuse.code) return HttpResponse.json(errorBody(refuse.code), { status: 409 })
      const terminal = make(list.length + 1, { agentId })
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
  return { created, closed, renamed, refuse, end }
}

beforeEach(() => statusSetters.clear())

describe('Terminal page', () => {
  const allowed = () => http.get(apiUrl('/terminal-access'), () => HttpResponse.json({ allowed: true, reason: null }))

  it("beside a conversation it shows the Agent's own terminals, and the address stays that of the conversation", async () => {
    const agent = makeAgent({ name: 'dev-helper' })
    const calls = terminalServer([make(1, { name: 'build', agentId: agent.id }), make(2, { name: 'logs', agentId: agent.id }), make(3, { name: 'of another' }), make(4, { name: 'done', agentId: agent.id, state: 'ended', endReason: 'exited' })])
    server.use(...baseHandlers([agent]), allowed())
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, defaultAgentPath(agent.id, 'chat'))
    await openInPanel(user, 'Terminal')
    const side = within(panel())
    expect(await side.findByRole('tab', { name: 'build', selected: true })).toBeInTheDocument()
    expect(side.queryByRole('tab', { name: 'of another' })).toBeNull()
    await user.click(side.getByRole('tab', { name: 'logs' }))
    expect(side.getByRole('tab', { name: 'logs', selected: true })).toBeInTheDocument()
    expect(side.getByTestId('screen-01900000-0000-7000-8000-000000000002')).toBeInTheDocument()
    // Opened again: the one that was chosen.
    await user.click(screen.getByRole('textbox', { name: 'Message' }))
    await openInPanel(user, 'Terminal')
    await waitFor(() => expect(side.getByTestId('screen-01900000-0000-7000-8000-000000000002')).toHaveFocus())
    expect(side.getByRole('tab', { name: 'logs', selected: true })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(defaultAgentPath(agent.id, 'chat'))
    expect(calls.created).toHaveLength(0)
  })

  it('starts one for the Agent when none of its own runs, one only, and a new one after that has ended', async () => {
    const agents = [makeAgent({ name: 'dev-helper' }), makeAgent({ name: 'second' })]
    const calls = terminalServer([make(1, { name: 'of another' })])
    server.use(...baseHandlers(agents), allowed())
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, defaultAgentPath(agents[0].id, 'chat'))
    await openInPanel(user, 'Terminal')
    const tab = (name: string) => within(panel()).findByRole('tab', { name, selected: true })
    await tab('Terminal 2')
    const hasCursor = () => waitFor(() => expect(screen.getByTestId('screen-01900000-0000-7000-8000-000000000002')).toHaveFocus())
    await hasCursor()
    await user.click(screen.getByRole('textbox', { name: 'Message' }))
    await openInPanel(user, 'Terminal')
    await hasCursor()
    await tab('Terminal 2')
    expect(calls.created).toEqual([{ agentId: agents[0].id }])

    // Coming back to the Agent starts none, though its shell has ended; opening the page does.
    calls.end('01900000-0000-7000-8000-000000000002')
    await act(() => router.navigate(defaultAgentPath(agents[1].id, 'chat')))
    await screen.findByRole('heading', { level: 1, name: 'second' })
    await act(() => router.navigate(defaultAgentPath(agents[0].id, 'chat')))
    await tab('Terminal 2')
    expect(calls.created).toHaveLength(1)
    await openInPanel(user, 'Terminal')
    await tab('Terminal 3')
    expect(calls.created).toEqual([{ agentId: agents[0].id }, { agentId: agents[0].id }])
  })

  it("says so when the Agent's folder is gone, and leads to the other terminals when there are too many", async () => {
    const agent = makeAgent({ name: 'dev-helper' })
    const calls = terminalServer([])
    calls.refuse.code = 'working_folder_missing'
    server.use(...baseHandlers([agent]), allowed())
    const user = userEvent.setup()
    renderRoutes(routes, defaultAgentPath(agent.id, 'chat'))
    await openInPanel(user, 'Terminal')
    expect(await within(panel()).findByText(/working folder is gone/)).toBeInTheDocument()
    expect(within(panel()).queryByRole('link', { name: 'See all terminals' })).toBeNull()
    expect(calls.created).toHaveLength(1)

    calls.refuse.code = 'terminal_limit'
    await user.click(within(panel()).getByRole('button', { name: 'Open a terminal' }))
    expect(await within(panel()).findByRole('link', { name: 'See all terminals' })).toHaveAttribute('href', '/terminal')
    calls.refuse.code = null
    await user.click(within(panel()).getByRole('button', { name: 'Open a terminal' }))
    expect(await within(panel()).findByRole('tab', { name: 'Terminal 1', selected: true })).toBeInTheDocument()
  })

  it('on a phone it is a page of its own; closing its last terminal starts no other one', async () => {
    actAsPhone()
    const agent = makeAgent({ name: 'dev-helper' })
    const calls = terminalServer([])
    server.use(...baseHandlers([agent]), allowed())
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, defaultAgentPath(agent.id, 'terminal'))
    await screen.findByRole('tab', { name: 'Terminal 1', selected: true })
    expect(router.state.location.pathname).toBe(defaultAgentPath(agent.id, 'terminal'))
    await user.click(screen.getByRole('button', { name: 'Close Terminal 1' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Close terminal' }))
    expect(await screen.findByRole('button', { name: 'Open a terminal' })).toBeInTheDocument()
    expect(calls.created).toHaveLength(1)
  })

  it('beside a conversation the shell gets the cursor when its tab is opened, and not when one comes back to the Agent, which still shows the terminal that was chosen', async () => {
    setWindowWidth(1600)
    const agents = [makeAgent({ name: 'dev-helper' }), makeAgent({ name: 'second' })]
    terminalServer([make(1, { name: 'build', agentId: agents[0].id }), make(2, { name: 'logs', agentId: agents[0].id })])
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
