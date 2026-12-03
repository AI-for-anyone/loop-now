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

// A signed desktop app downloads a new version by itself; once it is downloaded, the sidebar says so and offers to restart. The shell
// asks the person first when Agents are working, and never restarts by itself.
const agent = makeAgent({ name: 'Reviewer' })

const signed = (status: DesktopUpdateStatus): DesktopUpdateView => ({ ...status, automatic: true, canInstall: true })

function desktopWithUpdate(initial: DesktopUpdateStatus, answer: DesktopUpdateInstallResult = 'cancelled') {
  let push: ((view: DesktopUpdateView) => void) | undefined
  const installUpdate = vi.fn(async () => answer)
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
    downloadUpdate: async () => 'unavailable',
    setAutoUpdate: async () => undefined,
  }
  window.loopNowDesktop = bridge
  return { installUpdate, push: (status: DesktopUpdateStatus) => act(() => push?.(signed(status))) }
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

  it('appears when the shell finishes the download, and not while it is still downloading, only offered or only on the download page', async () => {
    const { push } = desktopWithUpdate({ state: 'downloading', version: '0.4.0' })
    const nav = await start()
    expect(within(nav).queryByRole('status', { name: 'New version' })).toBeNull()
    push({ state: 'downloadable', version: '0.4.1' })
    expect(within(nav).queryByRole('status', { name: 'New version' })).toBeNull()
    push({ state: 'available', version: '0.4.1' })
    expect(within(nav).queryByRole('status', { name: 'New version' })).toBeNull()
    push({ state: 'downloaded', version: '0.4.1' })
    expect(await within(nav).findByRole('status', { name: 'New version' })).toHaveTextContent('Version 0.4.1 downloaded — restart to update')
  })

  it('nothing in a browser or in a shell older than this', async () => {
    window.loopNowDesktop = { notify: vi.fn(), setBadge: vi.fn(), onNavigate: () => () => undefined }
    const nav = await start()
    expect(within(nav).queryByRole('status', { name: 'New version' })).toBeNull()
  })
})
