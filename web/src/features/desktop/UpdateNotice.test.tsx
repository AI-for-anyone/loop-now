import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routes } from '@/app/routes'
import { defaultAgentsPath, makeAgent } from '@/test/api'
import { openInboxStream } from '@/test/inbox'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import type { DesktopBridge, DesktopUpdateInstallResult, DesktopUpdateStatus, DesktopUpdateView } from './desktop'

// A signed desktop app offers a new version, which downloads when the person chooses "Download and update" (or by itself when they
// turned the switch for automatic updates on); the sidebar shows the offer, the download and its progress, and once it is downloaded
// offers to restart. The shell asks the person first when Agents are working, and never restarts by itself.
const agent = makeAgent({ name: 'Reviewer' })

const signed = (status: DesktopUpdateStatus): DesktopUpdateView => ({ ...status, automatic: false, canInstall: true })

function desktopWithUpdate(initial: DesktopUpdateStatus, answer: DesktopUpdateInstallResult = 'cancelled') {
  let push: ((view: DesktopUpdateView) => void) | undefined
  const installUpdate = vi.fn(async () => answer)
  const downloadUpdate = vi.fn(async (): Promise<'downloading' | 'unavailable'> => 'downloading')
  const bridge: DesktopBridge = {
    notify: vi.fn(),
    setBadge: vi.fn(),
    onNavigate: () => () => undefined,
    updateStatus: async () => signed(initial),
    onUpdateStatus: (listener) => {
      push = listener
      return () => {
        push = undefined
      }
    },
    installUpdate,
    downloadUpdate,
    setAutoUpdate: async () => undefined,
  }
  window.loopNowDesktop = bridge
  return { installUpdate, downloadUpdate, push: (status: DesktopUpdateStatus) => act(() => push?.(signed(status))) }
}

async function start() {
  server.use(...baseHandlers([agent]))
  renderRoutes(routes, defaultAgentsPath)
  await openInboxStream(0)
  return screen.findByRole('navigation', { name: 'Main navigation' })
}

afterEach(() => {
  delete window.loopNowDesktop
})

describe('A new version of the desktop app', () => {
  it('once downloaded, the sidebar says so; "Restart and update" asks the shell, which may still be told no', async () => {
    const { installUpdate } = desktopWithUpdate({ state: 'downloaded', version: '0.4.0' }, 'cancelled')
    const nav = await start()
    const notice = await within(nav).findByRole('status', { name: 'New version' })
    expect(notice).toHaveTextContent('Version 0.4.0 downloaded — restart to update')
    const user = userEvent.setup()
    await user.click(within(notice).getByRole('button', { name: 'Restart and update' }))
    expect(installUpdate).toHaveBeenCalledOnce()
    expect(within(notice).getByRole('button', { name: 'Restart and update' })).toBeEnabled()
  })

  it('while the app restarts, the button says so and cannot be pressed again', async () => {
    desktopWithUpdate({ state: 'downloaded', version: '0.4.0' }, 'restarting')
    const nav = await start()
    const user = userEvent.setup()
    await user.click(await within(nav).findByRole('button', { name: 'Restart and update' }))
    expect(within(nav).getByRole('button', { name: 'Restarting…' })).toBeDisabled()
  })

  it('a new version is offered; "Download and update" asks the shell, then the sidebar shows the download, how far it has got, and the restart', async () => {
    const { downloadUpdate, installUpdate, push } = desktopWithUpdate({ state: 'downloadable', version: '0.4.0' })
    const nav = await start()
    const notice = await within(nav).findByRole('status', { name: 'New version' })
    expect(notice).toHaveTextContent('Version 0.4.0 is available')
    expect(notice).not.toHaveTextContent('did not finish')
    expect(within(notice).queryByRole('button', { name: 'Restart and update' })).toBeNull()
    const user = userEvent.setup()
    await user.click(within(notice).getByRole('button', { name: 'Download and update' }))
    expect(downloadUpdate).toHaveBeenCalledOnce()
    push({ state: 'downloading', version: '0.4.0' })
    expect(notice).toHaveTextContent('Downloading version 0.4.0…')
    expect(within(notice).queryByRole('button')).toBeNull()
    push({ state: 'downloading', version: '0.4.0', percent: 42 })
    expect(notice).toHaveTextContent('Downloading version 0.4.0… 42%')
    push({ state: 'downloaded', version: '0.4.0' })
    expect(notice).toHaveTextContent('Version 0.4.0 downloaded — restart to update')
    await user.click(within(notice).getByRole('button', { name: 'Restart and update' }))
    expect(installUpdate).toHaveBeenCalledOnce()
  })

  it('a download that did not finish says so and offers it again', async () => {
    const { downloadUpdate, push } = desktopWithUpdate({ state: 'downloading', version: '0.4.0', percent: 10 })
    const nav = await start()
    const notice = await within(nav).findByRole('status', { name: 'New version' })
    push({ state: 'downloadable', version: '0.4.0', failed: true })
    expect(notice).toHaveTextContent('Version 0.4.0 is available')
    expect(notice).toHaveTextContent('The download did not finish. Try again.')
    await userEvent.setup().click(within(notice).getByRole('button', { name: 'Download and update' }))
    expect(downloadUpdate).toHaveBeenCalledOnce()
  })

  it('shows only a whole percent from 0 to 100 from the shell', async () => {
    const { push } = desktopWithUpdate({ state: 'downloading', version: '0.4.0', percent: 0 })
    const nav = await start()
    const notice = await within(nav).findByRole('status', { name: 'New version' })
    expect(notice).toHaveTextContent('Downloading version 0.4.0… 0%')
    for (const percent of [150, -1, 4.5, '42']) {
      push({ state: 'downloading', version: '0.4.0', percent } as unknown as DesktopUpdateStatus)
      expect(notice).toHaveTextContent(/^Downloading version 0\.4\.0…$/)
    }
  })

  it('nothing when there is no new version, or when this build only points to the download page', async () => {
    const { push } = desktopWithUpdate({ state: 'available', version: '0.4.1' })
    const nav = await start()
    expect(within(nav).queryByRole('status', { name: 'New version' })).toBeNull()
    push({ state: 'none' })
    expect(within(nav).queryByRole('status', { name: 'New version' })).toBeNull()
    push({ state: 'downloadable', version: '0.4.1' })
    expect(await within(nav).findByRole('status', { name: 'New version' })).toHaveTextContent('Version 0.4.1 is available')
  })

  it('nothing in a browser or in a shell older than this', async () => {
    window.loopNowDesktop = { notify: vi.fn(), setBadge: vi.fn(), onNavigate: () => () => undefined }
    const nav = await start()
    expect(within(nav).queryByRole('status', { name: 'New version' })).toBeNull()
  })
})
