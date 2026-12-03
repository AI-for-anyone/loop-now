import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routes } from '@/app/routes'
import type { DesktopBridge, DesktopUpdateView } from '@/features/desktop/desktop'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'

// Global settings › App updates, in the desktop app: the switch "Download and install updates automatically" (kept by the shell), what
// the shell knows about a new version, and the action that fits it.
function desktopWith(initial: DesktopUpdateView) {
  let view = initial
  let push: ((next: DesktopUpdateView) => void) | undefined
  const bridge = {
    platform: 'darwin',
    notify: vi.fn(),
    setBadge: vi.fn(),
    onNavigate: () => () => undefined,
    updateStatus: vi.fn(async () => view),
    onUpdateStatus: (listener: (next: DesktopUpdateView) => void) => {
      push = listener
      return () => {
        push = undefined
      }
    },
    installUpdate: vi.fn(async () => 'cancelled' as const),
    downloadUpdate: vi.fn(async () => 'downloading' as const),
    setAutoUpdate: vi.fn(async (on: boolean) => {
      view = { ...view, automatic: on }
      return view
    }),
  } satisfies DesktopBridge
  window.loopNowDesktop = bridge
  return { bridge, push: (next: DesktopUpdateView) => act(() => push?.(next)) }
}

async function openUpdates() {
  server.use(...baseHandlers([]))
  renderRoutes(routes, '/settings')
  return screen.findByRole('region', { name: 'App updates' })
}

afterEach(() => {
  delete window.loopNowDesktop
})

describe('Global settings › App updates (desktop app)', () => {
  it('the switch is on by default and turning it off asks the shell to keep it off', async () => {
    const { bridge } = desktopWith({ state: 'none', automatic: true, canInstall: true })
    const region = await openUpdates()
    const toggle = await within(region).findByRole('switch', { name: 'Download and install updates automatically' })
    expect(toggle).toBeChecked()
    expect(toggle).toHaveAccessibleDescription(/never restarts by itself/)
    await userEvent.setup().click(toggle)
    expect(bridge.setAutoUpdate).toHaveBeenCalledWith(false)
    await vi.waitFor(() => expect(within(region).getByRole('switch', { name: 'Download and install updates automatically' })).not.toBeChecked())
  })

  it('with the switch off, a new version is downloaded on request, then installs on Restart and update', async () => {
    const { bridge, push } = desktopWith({ state: 'downloadable', version: '0.4.0', automatic: false, canInstall: true })
    const region = await openUpdates()
    expect(await within(region).findByText('Version 0.4.0 is available')).toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(within(region).getByRole('button', { name: 'Download and update' }))
    expect(bridge.downloadUpdate).toHaveBeenCalledOnce()
    push({ state: 'downloading', version: '0.4.0', automatic: false, canInstall: true })
    expect(within(region).getByText('Downloading version 0.4.0…')).toBeInTheDocument()
    expect(within(region).queryByRole('button', { name: 'Download and update' })).toBeNull()
    push({ state: 'downloaded', version: '0.4.0', automatic: false, canInstall: true })
    expect(within(region).getByText('Version 0.4.0 downloaded — restart to update')).toBeInTheDocument()
    await user.click(within(region).getByRole('button', { name: 'Restart and update' }))
    expect(bridge.installUpdate).toHaveBeenCalledOnce()
  })

  it('a build that cannot install updates greys the switch out and links the download page', async () => {
    desktopWith({ state: 'available', version: '0.4.0', automatic: true, canInstall: false })
    const region = await openUpdates()
    expect(await within(region).findByRole('switch', { name: 'Download and install updates automatically' })).toBeDisabled()
    expect(within(region).getByText(/cannot update itself/)).toBeInTheDocument()
    expect(within(region).getByRole('link', { name: 'Open the download page' })).toHaveAttribute('href', 'https://github.com/AI-for-anyone/loop-now/releases/tag/v0.4.0')
  })

  it('not shown in a browser', async () => {
    server.use(...baseHandlers([]))
    renderRoutes(routes, '/settings')
    await screen.findByRole('region', { name: 'Language' })
    expect(screen.queryByRole('region', { name: 'App updates' })).toBeNull()
  })
})
