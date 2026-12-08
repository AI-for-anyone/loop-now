import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import { defaultProject, makeAgent, platformAgentsUrl, projectsUrl, toListItem } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers, userMenuButton } from '@/test/shell'

async function openMenu(path = '/settings') {
  const user = userEvent.setup()
  const result = renderRoutes(routes, path)
  await user.click(await waitFor(() => userMenuButton()))
  return { ...result, user, menu: await screen.findByRole('menu') }
}

describe('The account menu', () => {
  it('on a console with no Agents offers Get started with how far it got, and says which AI coding tool, extension and remote door are ready', async () => {
    server.use(...baseHandlers([]))
    const { menu, user, router } = await openMenu()
    // An AI coding tool is ready; the Guide is not made yet and the first run is not done.
    const start = await within(menu).findByRole('menuitem', { name: /Get started/ })
    await waitFor(() => expect(start).toHaveTextContent('2 steps left'))
    expect(await within(menu).findByRole('menuitem', { name: /^AI coding tools\s*Claude Code ready$/ })).toBeInTheDocument()
    expect(await within(menu).findByRole('menuitem', { name: /^Chrome extension\s*Not connected$/ })).toBeInTheDocument()
    expect(await within(menu).findByRole('menuitem', { name: /^Remote access\s*Off$/ })).toBeInTheDocument()
    await user.click(start)
    await waitFor(() => expect(router.state.location.pathname).toBe('/start'))
  })

  it('says when no AI coding tool is ready yet', async () => {
    server.use(
      http.get('*/runtimes', () => HttpResponse.json({ runtimes: [] })),
      ...baseHandlers([]),
    )
    const { menu } = await openMenu()
    expect(await within(menu).findByRole('menuitem', { name: /^AI coding tools\s*None ready yet$/ })).toBeInTheDocument()
  })

  it('for someone who already has Agents, has no Get started', async () => {
    server.use(http.get(projectsUrl, () => HttpResponse.json({ projects: [{ ...defaultProject, agentCount: 1 }] })), ...baseHandlers([makeAgent()]))
    const { menu } = await openMenu()
    await within(menu).findByRole('menuitem', { name: /AI coding tools/ })
    expect(within(menu).queryByRole('menuitem', { name: /Get started/ })).toBeNull()
  })

  it('keeps Get started while the Guide works on the first run, and drops it once the first run is done', async () => {
    const guide = makeAgent({ scope: 'platform', projectId: null, name: 'Guide' })
    server.use(http.get(platformAgentsUrl, () => HttpResponse.json({ agents: [toListItem(guide)] })), ...baseHandlers([]))
    window.localStorage.setItem('loop-now.firstRun', JSON.stringify({ guideId: guide.id }))
    const first = await openMenu()
    const start = await within(first.menu).findByRole('menuitem', { name: /Get started/ })
    await waitFor(() => expect(start).toHaveTextContent('1 step left'))
    first.unmount()

    window.localStorage.setItem('loop-now.firstRun', JSON.stringify({ guideId: guide.id, done: true }))
    const second = await openMenu()
    await within(second.menu).findByRole('menuitem', { name: /AI coding tools/ })
    expect(within(second.menu).queryByRole('menuitem', { name: /Get started/ })).toBeNull()
  })
})
