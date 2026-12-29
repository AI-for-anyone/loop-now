import { screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { routes } from '@/app/routes'
import { narrowQuery } from '@/lib/use-media-query'
import { agentsUrl, apiUrl, defaultAgentPath, errorBody, makeAgent, toListItem } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers, userMenuButton } from '@/test/shell'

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

function actAsNarrow() {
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
}

// The computers in the account menu at the bottom left; null when the menu lists none.
async function openAccountMenu(user: UserEvent) {
  await user.click(userMenuButton())
  return (await screen.findByRole('menu')).querySelector<HTMLElement>('[data-computers]')
}

describe('Switching computers', () => {
  it('is not offered when signed out or when only this computer is registered', async () => {
    const user = userEvent.setup()
    server.use(
      ...overviewHandlers(),
      http.get(apiUrl('/relay/hosts'), () => HttpResponse.json({ hosts: [] })),
      ...baseHandlers([]),
    )
    const { unmount } = renderRoutes(routes, '/')
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument()
    expect(await openAccountMenu(user)).toBeNull()
    unmount()

    server.use(
      ...overviewHandlers(),
      http.get(apiUrl('/relay/hosts'), () => HttpResponse.json({ hosts: [selfMac] })),
      ...baseHandlers([]),
    )
    renderRoutes(routes, '/')
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument()
    expect(await openAccountMenu(user)).toBeNull()
  })

  it('is in the account menu: it reads the list again, opens online computers in a new tab, and offline ones cannot be chosen', async () => {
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

    await waitFor(() => expect(hostRequests).toBeGreaterThan(0))
    const initialCalls = hostRequests
    const computers = (await openAccountMenu(user))!
    await waitFor(() => expect(hostRequests).toBeGreaterThan(initialCalls))
    expect(screen.queryByRole('button', { name: /Switch computer/ })).toBeNull()

    const current = computers.querySelector('[data-current-computer]')!
    expect(current).toHaveTextContent('Studio Mac')
    expect(current).toHaveTextContent('This computer')

    const online = within(computers).getByRole('menuitem', { name: /Travel MacBook/ })
    expect(online).toHaveAttribute('href', 'https://loop-now.app/open/host_laptop')
    expect(online).toHaveAttribute('target', '_blank')
    expect(online).toHaveAttribute('rel', 'noopener noreferrer')
    expect(online).toHaveTextContent('Online')
    expect(online.querySelector('[data-online="true"]')).not.toBeNull()

    // An offline computer without a name goes by its host name, says when it was last seen, and is no link.
    const offline = within(computers).getByRole('menuitem', { name: /mini98765432\.loop-now\.app/ })
    expect(offline).toHaveAttribute('aria-disabled', 'true')
    expect(offline).not.toHaveAttribute('href')
    expect(offline).toHaveTextContent(/Offline$/)
    expect(offline).toHaveAttribute('title', expect.stringMatching(/ · Last seen /))
    expect(offline.querySelector('[data-online="false"]')).not.toBeNull()
  })

  it('no page has a button for it; only the top bar of a window too narrow for the left side does', async () => {
    const agent = makeAgent({ name: 'Builder' })
    const handlers = [
      ...overviewHandlers(),
      http.get(apiUrl('/relay/hosts'), () => HttpResponse.json({ hosts: [selfMac, otherOnline, otherOffline] })),
      http.get(agentsUrl, () => HttpResponse.json({ agents: [toListItem(agent)] })),
      ...baseHandlers([agent]),
    ]
    server.use(...handlers)
    const user = userEvent.setup()
    for (const path of ['/', '/p/test-project', defaultAgentPath(agent.id, 'chat')]) {
      const view = renderRoutes(routes, path)
      await screen.findByRole('heading', { level: 1 })
      expect(await openAccountMenu(user)).not.toBeNull() // the list has arrived
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('button', { name: /Switch computer/ })).toBeNull()
      view.unmount()
    }

    actAsNarrow()
    renderRoutes(routes, defaultAgentPath(agent.id, 'chat'))
    const bar = screen.getByRole('button', { name: 'Open navigation' }).closest('header')!
    const trigger = await within(bar).findByRole('button', { name: 'Switch computer, current: Studio Mac' })
    expect(trigger).toHaveTextContent('Studio Mac')
    expect(screen.getAllByRole('button', { name: /Switch computer/ })).toHaveLength(1)

    await user.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: 'Your computers' })
    expect(dialog.querySelector('[data-current-computer]')).toHaveTextContent('Studio Mac')
    expect(within(dialog).getByRole('link', { name: /Travel MacBook/ })).toHaveAttribute('href', 'https://loop-now.app/open/host_laptop')
    expect(within(dialog).queryByRole('link', { name: /mini98765432/ })).toBeNull()
    expect(within(dialog).getByText('mini98765432.loop-now.app').closest('[aria-disabled="true"]')).toHaveTextContent('Offline')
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
    await screen.findByRole('heading', { level: 1, name: 'Overview' })
    await user.click(userMenuButton())
    const unsafe = await screen.findByRole('menuitem', { name: /Unsafe Host/ })
    expect(unsafe).toHaveAttribute('aria-disabled', 'true')
    expect(unsafe).not.toHaveAttribute('href')
    unmount()

    actAsNarrow()
    const narrow = renderRoutes(routes, '/')
    await user.click(await screen.findByRole('button', { name: 'Switch computer, current: Studio Mac' }))
    const dialog = await screen.findByRole('dialog', { name: 'Your computers' })
    expect(within(dialog).queryByRole('link', { name: /Unsafe Host/ })).toBeNull()
    expect(within(dialog).getByText('Unsafe Host')).toBeInTheDocument()
    narrow.unmount()
    window.matchMedia = defaultMatchMedia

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
    expect(await openAccountMenu(user)).toBeNull()
    expect(screen.queryByText(/Can't reach the server/)).toBeNull()
  })

  it('the account menu has the new name of this computer right after renaming it in settings', async () => {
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

    const section = await screen.findByRole('region', { name: 'This computer' })
    const input = await within(section).findByLabelText('Computer name')
    await user.clear(input)
    await user.type(input, 'Desk iMac')
    await user.click(within(section).getByRole('button', { name: 'Save name' }))

    await waitFor(() => expect(within(section).getByRole('button', { name: 'Save name' })).toBeDisabled())
    const computers = (await openAccountMenu(user))!
    await waitFor(() => expect(computers.querySelector('[data-current-computer]')).toHaveTextContent('Desk iMac'))
  })

  it('hides the console computer switcher and wordmark inside the mobile app WebView while keeping the navigation drawer button and console settings entry', async () => {
    setUserAgent('Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Mobile Safari/537.36 LoopNowApp/0.1.0')
    actAsNarrow()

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
