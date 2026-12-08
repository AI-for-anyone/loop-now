import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'

describe('Global settings tabs and routing', () => {
  const region = (name: string) => screen.getByRole('region', { name })
  const open = async (path = '/settings') => {
    server.use(...baseHandlers([]))
    const view = renderRoutes(routes, path)
    const title = await screen.findByRole('heading', { level: 1, name: 'Global settings' })
    return { ...view, title }
  }

  it('the header shows breadcrumb, server connection state, and 6 URL-backed SubNav tabs without the legacy SectionToc stub', async () => {
    const { title } = await open()
    const header = title.closest('header')!
    expect(within(header).getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('Global›Global settings')
    expect(await within(header).findByText('Server connected')).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Contents' })).toBeNull()

    const nav = screen.getByRole('navigation', { name: 'Global settings sections' })
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'General & Appearance',
      'AI coding tools',
      'Workspace & Local Mode',
      'Remote access',
      'Terminal',
      'Browser',
      'Server & Diagnostics',
    ])
  })

  it.each([
    ['/settings#local-mode', '/settings/workspace', '#local-mode'],
    ['/settings#settings-folder', '/settings/workspace', '#settings-folder'],
    ['/settings#settings-runtimes', '/settings/runtimes', '#settings-runtimes'],
    ['/settings#settings-writing', '/settings/runtimes', '#settings-writing'],
    // The models.json view is gone; its old link lands on the Runtimes tab.
    ['/settings#settings-models', '/settings/runtimes', ''],
    ['/settings#settings-server', '/settings/server', '#settings-server'],
    ['/settings#settings-clis', '/settings/server', '#settings-cli-templates'],
  ])('redirects legacy hash %s to %s%s', async (from, expectedPath, expectedHash) => {
    const { router } = await open(from)
    await waitFor(() => expect(router.state.location.pathname).toBe(expectedPath))
    expect(router.state.location.hash).toBe(expectedHash)
  })

  it('the UI language is a segmented button using semantic segment tokens', async () => {
    await open()
    const group = within(region('Language')).getByRole('radiogroup', { name: 'Language' })
    expect(group).toHaveClass('border', 'border-hairline', 'bg-segment-track')
    expect(within(group).getByRole('radio', { name: 'English' })).toHaveAttribute('aria-checked', 'true')
    expect(within(group).getByRole('radio', { name: 'English' })).toHaveClass('data-[state=on]:bg-segment-active')
  })

  it('switching theme between Risograph (Classic) and Minimal updates document.documentElement.dataset.skin', async () => {
    const user = userEvent.setup()
    await open()
    const appearance = region('Appearance')
    await user.click(within(appearance).getByRole('radio', { name: /Risograph \(Classic\)/ }))
    expect(document.documentElement.dataset.skin).toBe('plate')
    await user.click(within(appearance).getByRole('radio', { name: /Minimal/ }))
    expect(document.documentElement.dataset.skin).toBe('mono')
  })

  it('Workspace & Local Mode switches between Local mode and full-bleed Global folder', async () => {
    const user = userEvent.setup()
    await open('/settings/workspace')
    const local = region('Local mode')
    expect(local).toHaveAttribute('id', 'local-mode')
    const switches = await within(local).findAllByRole('switch')
    expect(switches).toHaveLength(4)
    for (const item of switches) {
      expect(item).toHaveClass('bg-switch-track', 'data-[state=checked]:bg-cta-bg')
      expect(item.closest('li')).toHaveClass('border-b', 'border-hairline')
      expect(item.nextElementSibling).toHaveTextContent(item.getAttribute('aria-checked') === 'true' ? 'On' : 'Off')
    }

    const viewSwitch = screen.getByRole('radiogroup', { name: 'Workspace & Local Mode view' })
    await user.click(within(viewSwitch).getByRole('radio', { name: 'Global Folder' }))
    const folder = region('Global folder')
    expect(folder.querySelector('[data-file-manager]')).not.toBeNull()
    expect(folder).not.toHaveClass('shadow-print-rest')
  })

  it('Runtimes renders the runtime cards, Pi among them, and who writes with AI; there is no models.json view', async () => {
    await open('/settings/runtimes')
    const card = await within(region('Agent runtimes')).findByRole('region', { name: 'Claude Code' })
    expect(card).toHaveClass('border', 'border-hairline-strong', 'bg-surface-control', 'shadow-surface')
    expect(within(card).getByText('Claude Code')).toHaveClass('font-display-cn')
    expect(within(region('Agent runtimes')).getByRole('region', { name: 'Pi' })).toBeInTheDocument()
    expect(region('Writing with AI')).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: /view/ })).toBeNull()
    expect(screen.queryByText('models.json')).toBeNull()
  })

  it('Server & Diagnostics shows the relocated read-only note, server details, and CLI templates', async () => {
    await open('/settings/server')
    const note = screen.getByText('Local mode and folders can be edited here; server environment configuration remains read-only.').closest('[role="note"]')!
    expect(note).toHaveClass('rounded-card', 'border')
    const serverSection = region('Server')
    for (const label of ['Default organization', 'Default project', 'API address', 'Version', 'Connection']) {
      expect(within(serverSection).getByText(label)).toBeInTheDocument()
    }
    expect(region('CLI templates')).toBeInTheDocument()
  })
})
