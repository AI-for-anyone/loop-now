import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { routes } from '@/app/routes'
import { narrowQuery } from '@/lib/use-media-query'
import { apiUrl, defaultAgentPath, errorBody, makeAgent } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'

const selfMac: Schemas['RelayHost'] = {
  id: 'host_self',
  name: 'Studio Mac',
  hostname: 'studio123456.loop-now.app',
  url: 'https://studio123456.loop-now.app',
  online: true,
  lastSeenAt: '2026-11-28T12:00:00Z',
  self: true,
  openUrl: 'https://loop-now.app/open/host_self',
}

const otherOnline: Schemas['RelayHost'] = {
  id: 'host_laptop',
  name: 'Travel MacBook',
  hostname: 'travel654321.loop-now.app',
  url: 'https://travel654321.loop-now.app',
  online: true,
  lastSeenAt: '2026-11-28T12:01:00Z',
  self: false,
  openUrl: 'https://loop-now.app/open/host_laptop',
}

const otherOffline: Schemas['RelayHost'] = {
  id: 'host_mini',
  name: null,
  hostname: 'mini98765432.loop-now.app',
  url: 'https://mini98765432.loop-now.app',
  online: false,
  lastSeenAt: '2026-11-28T09:30:00Z',
  self: false,
  openUrl: 'https://loop-now.app/open/host_mini',
}

const overviewHandlers = () => [
  http.get(apiUrl('/usage'), () => HttpResponse.json({ from: null, to: null, rows: [] })),
  http.get(apiUrl('/anomalies'), () => HttpResponse.json({ items: [], total: 0, nextCursor: null })),
]

const defaultMatchMedia = window.matchMedia
const defaultUserAgentDescriptor = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')

function setUserAgent(value: string) {
  Object.defineProperty(window.navigator, 'userAgent', {
    value,
    configurable: true,
  })
}

afterEach(() => {
  window.matchMedia = defaultMatchMedia
  if (defaultUserAgentDescriptor) {
    Object.defineProperty(window.navigator, 'userAgent', defaultUserAgentDescriptor)
  } else {
    delete (window.navigator as { userAgent?: string }).userAgent
  }
})

describe('ComputerSwitcher', () => {
  it('stays hidden when signed out or when only this computer is registered', async () => {
    server.use(
      ...overviewHandlers(),
      http.get(apiUrl('/relay/hosts'), () => HttpResponse.json({ hosts: [] })),
      ...baseHandlers([]),
    )
    const { unmount } = renderRoutes(routes, '/')
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Switch computer/ })).toBeNull()
    unmount()

    server.use(
      ...overviewHandlers(),
      http.get(apiUrl('/relay/hosts'), () => HttpResponse.json({ hosts: [selfMac] })),
      ...baseHandlers([]),
    )
    renderRoutes(routes, '/')
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Switch computer/ })).toBeNull()
  })

  it('shows this computer in the desktop header, refreshes on open, links online computers in a new tab, and keeps offline computers non-clickable', async () => {
    let hostRequests = 0
    server.use(
      ...overviewHandlers(),
      http.get(apiUrl('/relay/hosts'), () => {
        hostRequests += 1
        return HttpResponse.json({ hosts: [selfMac, otherOnline, otherOffline] })
      }),
      ...baseHandlers([]),
    )

    const user = userEvent.setup()
    renderRoutes(routes, '/')

    const trigger = await screen.findByRole('button', { name: 'Switch computer, current: Studio Mac' })
    expect(trigger).toHaveTextContent('Studio Mac')
    expect(trigger).toHaveClass('text-[13.5px]')
    const initialCalls = hostRequests

    await user.click(trigger)
    await waitFor(() => expect(hostRequests).toBeGreaterThan(initialCalls))

    const dialog = await screen.findByRole('dialog', { name: 'Your computers' })
    const current = dialog.querySelector('[data-current-computer]')!
    expect(current).toHaveTextContent('Studio Mac')
    expect(current).toHaveTextContent('This computer')
    expect(current).toHaveClass('text-[14px]')

    const onlineLink = within(dialog).getByRole('link', { name: /Travel MacBook/ })
    expect(onlineLink).toHaveAttribute('href', 'https://loop-now.app/open/host_laptop')
    expect(onlineLink).toHaveAttribute('target', '_blank')
    expect(onlineLink).toHaveAttribute('rel', 'noopener noreferrer')
    expect(onlineLink).toHaveTextContent('Online')
    expect(onlineLink.querySelector('[data-online="true"]')).not.toBeNull()

    // Unnamed offline computer falls back to its hostname, shows Offline, and is not a link.
    expect(within(dialog).queryByRole('link', { name: /mini98765432\.loop-now\.app/ })).toBeNull()
    const offlineRow = within(dialog).getByText('mini98765432.loop-now.app').closest('[aria-disabled="true"]')!
    expect(offlineRow).not.toBeNull()
    expect(offlineRow).toHaveTextContent('Offline')
    expect(offlineRow.querySelector('[data-online="false"]')).not.toBeNull()
  })

  it('renders in the AgentDetail header on wide screens and in the sticky top header on narrow phone screens without duplicating', async () => {
    const agent = makeAgent({ name: 'Builder' })
    server.use(
      http.get(apiUrl('/relay/hosts'), () => HttpResponse.json({ hosts: [selfMac, otherOnline] })),
      ...baseHandlers([agent]),
    )

    const { unmount } = renderRoutes(routes, defaultAgentPath(agent.id, 'chat'))
    const agentHeader = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-agent-header]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(await within(agentHeader).findByRole('button', { name: 'Switch computer, current: Studio Mac' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Switch computer, current: Studio Mac' })).toHaveLength(1)
    unmount()

    // Phone width: switcher appears only in the sticky top bar (next to menu and settings), not inside the Agent header.
    window.matchMedia = ((query: string) => ({
      matches: query === narrowQuery,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia

    const user = userEvent.setup()
    renderRoutes(routes, defaultAgentPath(agent.id, 'chat'))
    const mobileHeader = screen.getByRole('button', { name: 'Open navigation' }).closest('header')!
    const mobileTrigger = await within(mobileHeader).findByRole('button', { name: 'Switch computer, current: Studio Mac' })
    expect(screen.getAllByRole('button', { name: 'Switch computer, current: Studio Mac' })).toHaveLength(1)

    await user.click(mobileTrigger)
    const dialog = await screen.findByRole('dialog', { name: 'Your computers' })
    expect(within(dialog).getByRole('link', { name: /Travel MacBook/ })).toHaveAttribute('href', 'https://loop-now.app/open/host_laptop')
  })

  it('refuses disallowed openUrl schemes and fails quietly on 502 relay_failed', async () => {
    const badHost: Schemas['RelayHost'] = {
      ...otherOnline,
      id: 'host_bad',
      name: 'Unsafe Host',
      openUrl: 'javascript:alert(1)',
    }
    server.use(
      ...overviewHandlers(),
      http.get(apiUrl('/relay/hosts'), () => HttpResponse.json({ hosts: [selfMac, badHost] })),
      ...baseHandlers([]),
    )

    const user = userEvent.setup()
    const { unmount } = renderRoutes(routes, '/')
    await user.click(await screen.findByRole('button', { name: 'Switch computer, current: Studio Mac' }))
    const dialog = await screen.findByRole('dialog', { name: 'Your computers' })
    expect(within(dialog).queryByRole('link', { name: /Unsafe Host/ })).toBeNull()
    expect(within(dialog).getByText('Unsafe Host')).toBeInTheDocument()
    unmount()

    server.use(
      ...overviewHandlers(),
      http.get(apiUrl('/relay/hosts'), () =>
        HttpResponse.json(errorBody('relay_failed', 'Could not reach relay'), {
          status: 502,
          headers: { 'Loop-Now-Version': 'test' },
        }),
      ),
      ...baseHandlers([]),
    )
    renderRoutes(routes, '/')
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Switch computer/ })).toBeNull()
    expect(screen.queryByText(/Can't reach the server/)).toBeNull()
  })

  it('updates this computer name in the header switcher immediately after renaming it in settings', async () => {
    let computer: Schemas['Computer'] = { name: 'Studio Mac', defaultName: 'Studio Mac', custom: false }
    server.use(
      http.get(apiUrl('/computer'), () => HttpResponse.json(computer)),
      http.patch(apiUrl('/computer'), async ({ request }) => {
        const body = (await request.json()) as Schemas['ComputerPatch']
        const next = body.name?.trim() || computer.defaultName
        computer = { name: next, defaultName: computer.defaultName, custom: next !== computer.defaultName }
        return HttpResponse.json(computer)
      }),
      http.get(apiUrl('/relay/hosts'), () =>
        HttpResponse.json({ hosts: [{ ...selfMac, name: computer.name }, otherOnline] }),
      ),
      ...baseHandlers([]),
    )

    const user = userEvent.setup()
    renderRoutes(routes, '/settings/devices')

    expect(await screen.findByRole('button', { name: 'Switch computer, current: Studio Mac' })).toBeInTheDocument()

    const section = await screen.findByRole('region', { name: 'This computer' })
    const input = await within(section).findByLabelText('Computer name')
    await user.clear(input)
    await user.type(input, 'Desk iMac')
    await user.click(within(section).getByRole('button', { name: 'Save name' }))

    expect(await screen.findByRole('button', { name: 'Switch computer, current: Desk iMac' })).toBeInTheDocument()
  })

  it('hides the console computer switcher and wordmark inside the mobile app WebView while keeping the navigation drawer button and console settings entry', async () => {
    setUserAgent('Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Mobile Safari/537.36 LoopNowApp/0.1.0')
    window.matchMedia = ((query: string) => ({
      matches: query === narrowQuery,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia

    let hostsFetched = false
    server.use(
      ...overviewHandlers(),
      http.get(apiUrl('/relay/hosts'), () => {
        hostsFetched = true
        return HttpResponse.json({ hosts: [selfMac, otherOnline] })
      }),
      ...baseHandlers([]),
    )

    const user = userEvent.setup()
    renderRoutes(routes, '/')
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument()
    await waitFor(() => expect(hostsFetched).toBe(true))

    // Computer switcher is owned by the native app bar in embedded mode.
    expect(screen.queryByRole('button', { name: /Switch computer/ })).toBeNull()

    const mobileHeader = screen.getByRole('button', { name: 'Open navigation' }).closest('header')!
    expect(mobileHeader).toHaveAttribute('data-embedded', 'true')
    expect(mobileHeader.querySelector('[data-brand-wordmark]')).toBeNull()
    expect(within(mobileHeader).getByRole('link', { name: 'Global settings' })).toHaveAttribute('href', '/settings')

    // Sidebar drawer still opens from the embedded console bar.
    await user.click(within(mobileHeader).getByRole('button', { name: 'Open navigation' }))
    expect(await screen.findByRole('dialog', { name: 'Main navigation' })).toBeInTheDocument()
  })
})
