import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { routes } from '@/app/routes'
import type { DesktopConfirmRequest, DesktopConfirmResult } from '@/features/desktop/desktop'
import { apiUrl, context, errorBody } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers, userMenuButton } from '@/test/shell'

afterEach(() => {
  delete window.loopNowDesktop
  vi.restoreAllMocks()
})

const off: Schemas['TerminalSettings'] = { enabled: false, source: null, unavailable: null, confirmation: 'desktop' }

// The page in the Loop Now app's window: confirmChange answers like the app after the system's prompt.
function inApp(answer: DesktopConfirmResult) {
  const confirmChange = vi.fn<(request: DesktopConfirmRequest) => Promise<DesktopConfirmResult>>(async () => answer)
  window.loopNowDesktop = { notify: vi.fn(), setBadge: vi.fn(), onNavigate: () => () => undefined, confirmChange }
  return confirmChange
}

function terminalServer(initial: Schemas['TerminalSettings'], extra: { terminals?: Schemas['Terminal'][]; usage?: Schemas['TerminalUsageEvent'][] } = {}) {
  let settings = initial
  const puts: Schemas['TerminalSettingsUpdate'][] = []
  server.use(
    ...baseHandlers([]),
    http.get(apiUrl('/terminal-settings'), () => HttpResponse.json(settings)),
    http.put(apiUrl('/terminal-settings'), async ({ request }) => {
      const body = (await request.json()) as Schemas['TerminalSettingsUpdate']
      puts.push(body)
      if (body.enabled && body.confirmation !== 'ok-token') return HttpResponse.json(errorBody('confirmation_required'), { status: 403 })
      settings = { ...settings, enabled: body.enabled, source: body.enabled ? 'confirmation' : null }
      return HttpResponse.json(settings)
    }),
    http.get(apiUrl('/terminal-access'), () => HttpResponse.json(settings.enabled ? { allowed: true, reason: null } : { allowed: false, reason: 'off' })),
    http.get(apiUrl('/terminals'), () => HttpResponse.json({ terminals: extra.terminals ?? [], max: 8 })),
    http.get(apiUrl('/terminal-usage'), () => HttpResponse.json({ events: extra.usage ?? [] })),
  )
  return puts
}

const running: Schemas['Terminal'] = {
  id: '01900000-0000-7000-8000-0000000000a1', number: 2, name: 'build', title: null, state: 'running', createdAt: '2026-12-07T08:00:00Z',
  lastUsedAt: '2026-12-07T08:30:00Z', openedBy: { kind: 'device', deviceId: '01900000-0000-7000-8000-000000000001', deviceName: 'Pixel · App' }, agentId: null,
  viewers: 1, cols: 80, rows: 24, endedAt: null, endReason: null, exitCode: null,
}

describe('Settings › Terminal', () => {
  it('turns on only after the person confirms in the app, and sends the confirmation with the change', async () => {
    const puts = terminalServer(off)
    const confirm = inApp({ confirmation: 'ok-token' })
    const user = userEvent.setup()
    renderRoutes(routes, '/settings/terminal')
    const toggle = await screen.findByRole('switch', { name: 'Allow the terminal' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByText(/asks for Touch ID or your login password/)).toBeInTheDocument()
    await user.click(userMenuButton())
    await screen.findByRole('menuitem', { name: 'Tasks' })
    expect(screen.queryByRole('menuitem', { name: 'Terminal' })).toBeNull()
    await user.keyboard('{Escape}')

    await user.click(toggle)
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
    expect(confirm).toHaveBeenCalledWith({ action: 'enable_terminal' })
    expect(puts).toEqual([{ enabled: true, confirmation: 'ok-token' }])
    // The account menu gets its Terminal entry once it may be used.
    await user.click(userMenuButton())
    expect(await screen.findByRole('menuitem', { name: 'Terminal' })).toBeInTheDocument()
  })

  it('changes nothing when the confirmation is cancelled or did not come through', async () => {
    const puts = terminalServer(off)
    const confirm = inApp({ error: 'cancelled' })
    const user = userEvent.setup()
    renderRoutes(routes, '/settings/terminal')
    const toggle = await screen.findByRole('switch', { name: 'Allow the terminal' })
    await user.click(toggle)
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing changed: the confirmation was cancelled.')
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(puts).toEqual([])
    confirm.mockResolvedValueOnce({ error: 'busy' })
    await user.click(toggle)
    expect(await screen.findByRole('alert')).toHaveTextContent('A confirmation is already open')
  })

  it('in a browser on this computer it can only say to use the app', async () => {
    terminalServer(off)
    renderRoutes(routes, '/settings/terminal')
    const toggle = await screen.findByRole('switch', { name: 'Allow the terminal' })
    expect(toggle).toBeDisabled()
    expect(screen.getByRole('note')).toHaveTextContent("Turn it on in the Loop Now app on this computer")
  })

  it('says when only the configuration can turn it on, or the server cannot run terminals', async () => {
    terminalServer({ ...off, confirmation: 'none' })
    inApp({ confirmation: 'ok-token' })
    const { unmount } = renderRoutes(routes, '/settings/terminal')
    expect(await screen.findByRole('note')).toHaveTextContent('LOOP_NOW_TERMINAL=on')
    expect(screen.getByRole('switch', { name: 'Allow the terminal' })).toBeDisabled()
    unmount()

    terminalServer({ ...off, unavailable: 'root' })
    renderRoutes(routes, '/settings/terminal')
    expect(await screen.findByRole('note')).toHaveTextContent('The server runs as root')
    expect(screen.getByRole('switch', { name: 'Allow the terminal' })).toBeDisabled()
  })

  it('while on: lists running terminals, closes one, shows the record, and turns off after asking', async () => {
    const usage: Schemas['TerminalUsageEvent'][] = [
      { id: '01900000-0000-7000-8000-0000000000e2', at: '2026-12-07T08:31:00Z', kind: 'ended', by: null, terminalId: running.id, terminalNumber: 1, device: null, endReason: 'idle' },
      { id: '01900000-0000-7000-8000-0000000000e1', at: '2026-12-07T08:30:00Z', kind: 'device_allowed', by: { kind: 'computer', deviceId: null, deviceName: null }, terminalId: null, terminalNumber: null, device: { id: '01900000-0000-7000-8000-000000000001', name: 'Pixel · App' }, endReason: null },
      { id: '01900000-0000-7000-8000-0000000000e0', at: '2026-12-07T08:00:00Z', kind: 'enabled', by: { kind: 'configuration', deviceId: null, deviceName: null }, terminalId: null, terminalNumber: null, device: null, endReason: null },
    ]
    const puts = terminalServer({ ...off, enabled: true, source: 'confirmation' }, { terminals: [running], usage })
    const closed: string[] = []
    server.use(
      http.delete(apiUrl('/terminals/:terminalId'), ({ params }) => {
        closed.push(String(params.terminalId))
        return new HttpResponse(null, { status: 204 })
      }),
    )
    inApp({ confirmation: 'ok-token' })
    const user = userEvent.setup()
    renderRoutes(routes, '/settings/terminal')
    const runningSection = await screen.findByRole('region', { name: 'Running terminals' })
    const row = (await within(runningSection).findByText('build')).closest('li')!
    expect(row).toHaveTextContent('Pixel · App')
    await user.click(within(row).getByRole('button', { name: 'Close build' }))
    await waitFor(() => expect(closed).toEqual([running.id]))

    const record = screen.getByRole('region', { name: 'Usage record' })
    const items = within(record).getAllByRole('listitem')
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Terminal 1 ended · nobody connected for 24 hours'),
      expect.stringContaining('Allowed Pixel · App to use the terminal'),
      expect.stringContaining('Turned the terminal on'),
    ])
    expect(items[2]).toHaveTextContent("The server's configuration")

    await user.click(screen.getByRole('switch', { name: 'Allow the terminal' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('The 1 running terminal ends and every device is disconnected.')
    await user.click(within(dialog).getByRole('button', { name: 'Turn off' }))
    await waitFor(() => expect(puts).toEqual([{ enabled: false }]))
  })

  it('at the remote door only says it is changed on the computer', async () => {
    terminalServer(off)
    server.use(http.get(apiUrl('/context'), () => HttpResponse.json({ ...context, door: 'remote' })))
    renderRoutes(routes, '/settings/terminal')
    expect(await screen.findByText('Terminal settings can be changed only on the computer.')).toBeInTheDocument()
    expect(screen.queryByRole('switch')).toBeNull()
  })
})
