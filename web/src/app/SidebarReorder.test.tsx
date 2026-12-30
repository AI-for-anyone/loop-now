import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { reachability } from '@/api/client'
import { routes } from '@/app/routes'
import { apiUrl, defaultProject, errorBody, makeAgent, makeProject } from '@/test/api'
import { projectBackend } from '@/test/projects'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { actAsComputer, actAsPhone, openPhoneDrawer, sidebar } from '@/test/shell'
import { t } from '@/i18n'

const ROW = 36

function setupTree() {
  const loopNow = makeProject({ name: 'loop-now' })
  const openDesign = makeProject({ name: 'open-design' })
  const sandbox = makeProject({ name: 'sandbox' })
  const web = makeAgent({ name: 'loop-now-web', projectId: loopNow.id })
  const main = makeAgent({ name: 'loop-now-main', projectId: loopNow.id })
  const verify = makeAgent({ name: 'loop-now-verify', projectId: loopNow.id })
  const design = makeAgent({ name: 'design-critic', projectId: openDesign.id })
  const notes = makeAgent({ name: 'notes-writer', scope: 'platform', projectId: null })
  const digest = makeAgent({ name: 'daily-digest', scope: 'platform', projectId: null })
  const backend = projectBackend({ projects: [defaultProject, loopNow, openDesign, sandbox], agents: [web, main, verify, design, notes, digest] })
  server.use(
    ...backend.handlers,
    http.get(apiUrl('/usage'), () => HttpResponse.json({ from: null, to: null, rows: [] })),
    http.get(apiUrl('/anomalies'), () => HttpResponse.json({ items: [], total: 0, nextCursor: null })),
  )
  return { ...backend, loopNow, openDesign, sandbox, web, main, verify, design, notes, digest }
}

// jsdom has no layout: give the rows of a list ROW px each from the top, and the tree a tall box so it does not scroll.
function layOut(list: HTMLElement) {
  const rows = [...list.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.hasAttribute('data-reorder-item'))
  rows.forEach((row, index) => {
    row.getBoundingClientRect = () => new DOMRect(0, index * ROW, 240, ROW - 2)
  })
  list.getBoundingClientRect = () => new DOMRect(0, 0, 240, rows.length * ROW)
  const tree = sidebar().querySelector<HTMLElement>('[data-sidebar-scroll]')!
  tree.getBoundingClientRect = () => new DOMRect(0, -1000, 240, 3000)
  return rows
}

const pointer = (type: string, y: number) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, clientX: 40, clientY: y })

// Press on target at row `from` and move the pointer to y, without letting go.
function dragTo(target: HTMLElement, from: number, y: number) {
  fireEvent(target, pointer('pointerdown', from * ROW + ROW / 2))
  fireEvent(window, pointer('pointermove', from * ROW + ROW / 2 + (y > from * ROW ? 8 : -8)))
  fireEvent(window, pointer('pointermove', y))
}

const names = (list: HTMLElement) =>
  [...list.children].filter((el) => el.hasAttribute('data-reorder-item')).map((el) => {
    const link = el.querySelector('a')
    return (link?.querySelector('[data-row-name]') ?? link)?.textContent?.trim() ?? ''
  })

describe('reordering the sidebar', () => {
  it('drags a project to the top with a drop line, saves the order, and a plain click still opens a row', async () => {
    const { state, sandbox, loopNow, openDesign } = setupTree()
    const { router } = renderRoutes(routes, '/')
    const list = await within(sidebar()).findByRole('list', { name: 'Projects' })
    await within(list).findByRole('link', { name: 'sandbox' })
    layOut(list)

    dragTo(within(list).getByRole('link', { name: 'sandbox' }), 3, 4)
    const line = list.querySelector<HTMLElement>('[data-drop-line]')
    expect(line).not.toBeNull()
    expect(line!.style.top).toBe('-2px')
    expect(within(list).getByRole('link', { name: 'sandbox' }).closest('li')).toHaveClass('opacity-40')

    fireEvent(window, pointer('pointerup', 4))
    // The click that ends the drag does not open the project.
    fireEvent.click(within(list).getByRole('link', { name: 'sandbox' }))
    expect(router.state.location.pathname).toBe('/')
    expect(list.querySelector('[data-drop-line]')).toBeNull()

    await waitFor(() => expect(names(list)).toEqual(['sandbox', 'test-project', 'loop-now', 'open-design']))
    expect(state.requests).toContainEqual({ method: 'PUT', path: '/api/v1/projects/order', body: { projectIds: [sandbox.id, defaultProject.id, loopNow.id, openDesign.id] } })

    // A press and release without moving is a click.
    fireEvent(within(list).getByRole('link', { name: 'open-design' }), pointer('pointerdown', 3 * ROW + 10))
    fireEvent(window, pointer('pointerup', 3 * ROW + 10))
    fireEvent.click(within(list).getByRole('link', { name: 'open-design' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/p/open-design'))
    expect(state.requests.filter((r) => r.method === 'PUT')).toHaveLength(1)
  })

  it('keeps an Agent in its own project, and Escape cancels a drag', async () => {
    const { state, loopNow, web, main, verify } = setupTree()
    renderRoutes(routes, `/p/${loopNow.name}`)
    const list = await within(sidebar()).findByRole('list', { name: t.shell.tree.projectAgents('loop-now') })
    await within(list).findByRole('link', { name: /^loop-now-verify/ })
    layOut(list)

    // Far below its project (over the projects after it): it lands last in its own list.
    dragTo(within(list).getByRole('link', { name: /^loop-now-web/ }), 0, 900)
    expect(list.querySelector('[data-drop-line]')).not.toBeNull()
    fireEvent(window, pointer('pointerup', 900))
    await waitFor(() => expect(names(list)).toEqual(['loop-now-main', 'loop-now-verify', 'loop-now-web']))
    expect(state.requests).toContainEqual({
      method: 'PUT',
      path: `/api/v1/projects/${loopNow.id}/agents/order`,
      body: { agentIds: [main.id, verify.id, web.id] },
    })

    // Last to first, then Escape: nothing moves, nothing is sent.
    layOut(list)
    dragTo(within(list).getByRole('link', { name: /^loop-now-web/ }), 2, 2)
    expect(list.querySelector('[data-drop-line]')).not.toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(list.querySelector('[data-drop-line]')).toBeNull()
    fireEvent(window, pointer('pointerup', 2))
    expect(names(list)).toEqual(['loop-now-main', 'loop-now-verify', 'loop-now-web'])
    expect(state.requests.filter((r) => r.method === 'PUT')).toHaveLength(1)
  })

  it('on a touch screen wide enough for the left side, moves rows with Move up / Move down in the ⋯ menu, for projects, Agents and platform Agents', async () => {
    const { state, loopNow, web, main, verify, notes, digest } = setupTree()
    const user = userEvent.setup()
    renderRoutes(routes, `/p/${loopNow.name}`)
    const nav = sidebar()
    const agents = await within(nav).findByRole('list', { name: t.shell.tree.projectAgents('loop-now') })
    await within(agents).findByRole('link', { name: /^loop-now-verify/ })

    await user.click(within(agents).getByRole('button', { name: t.shell.tree.agentActions('loop-now-web') }))
    expect(await screen.findByRole('menuitem', { name: 'Move up' })).toHaveAttribute('data-disabled')
    await user.click(screen.getByRole('menuitem', { name: 'Move down' }))
    await waitFor(() => expect(names(agents)).toEqual(['loop-now-main', 'loop-now-web', 'loop-now-verify']))
    expect(state.requests).toContainEqual({ method: 'PUT', path: `/api/v1/projects/${loopNow.id}/agents/order`, body: { agentIds: [main.id, web.id, verify.id] } })

    const platform = await within(nav).findByRole('list', { name: 'Platform Agents' })
    await within(platform).findByRole('link', { name: /^daily-digest/ })
    await user.click(within(platform).getByRole('button', { name: t.shell.tree.agentActions('daily-digest') }))
    expect(await screen.findByRole('menuitem', { name: 'Move down' })).toHaveAttribute('data-disabled')
    await user.click(screen.getByRole('menuitem', { name: 'Move up' }))
    await waitFor(() => expect(names(platform)).toEqual(['daily-digest', 'notes-writer']))
    expect(state.requests).toContainEqual({ method: 'PUT', path: '/api/v1/platform/agents/order', body: { agentIds: [digest.id, notes.id] } })

    const projects = within(nav).getByRole('list', { name: 'Projects' })
    await user.click(within(projects).getByRole('button', { name: t.shell.tree.projectActions('test-project') }))
    await user.click(await screen.findByRole('menuitem', { name: 'Move down' }))
    await waitFor(() => expect(names(projects)).toEqual(['loop-now', 'test-project', 'open-design', 'sandbox']))
  })

  it('goes back to the real order with a short message when the list changed elsewhere', async () => {
    const { state, loopNow, sandbox } = setupTree()
    const user = userEvent.setup()
    renderRoutes(routes, '/')
    const nav = sidebar()
    const projects = await within(nav).findByRole('list', { name: 'Projects' })
    await within(projects).findByRole('link', { name: 'sandbox' })

    // Another console moved sandbox to the top and made a project this console has not read yet.
    const extra = makeProject({ name: 'extra' })
    state.projects = [sandbox, defaultProject, loopNow, state.projects[2], extra]
    await user.click(within(projects).getByRole('button', { name: t.shell.tree.projectActions('test-project') }))
    await user.click(await screen.findByRole('menuitem', { name: 'Move down' }))

    expect(await screen.findByText(t.shell.tree.reorderStale)).toBeInTheDocument()
    await waitFor(() => expect(names(projects)).toEqual(['sandbox', 'test-project', 'loop-now', 'open-design', 'extra']))
  })

  it('says so and goes back when saving fails', async () => {
    setupTree()
    server.use(http.put(apiUrl('/projects/order'), () => HttpResponse.json(errorBody('internal_error'), { status: 500 })))
    const user = userEvent.setup()
    renderRoutes(routes, '/')
    const projects = await within(sidebar()).findByRole('list', { name: 'Projects' })
    await within(projects).findByRole('link', { name: 'sandbox' })
    await user.click(within(projects).getByRole('button', { name: t.shell.tree.projectActions('sandbox') }))
    await user.click(await screen.findByRole('menuitem', { name: 'Move up' }))
    expect(await screen.findByText(t.shell.tree.reorderFailed)).toBeInTheDocument()
    await waitFor(() => expect(names(projects)).toEqual(['test-project', 'loop-now', 'open-design', 'sandbox']))
  })

  const itemsOf = async (user: ReturnType<typeof userEvent.setup>, button: HTMLElement) => {
    await user.click(button)
    const menu = await screen.findByRole('menu')
    const items = [...menu.children].map((child) => (child.getAttribute('role') === 'separator' ? '—' : child.textContent))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    return items
  }
  const MOVES = ['—', 'Move up', 'Move down']

  it('on a computer the ⋯ menus do not offer what dragging does, and end without a line', async () => {
    actAsComputer()
    const { loopNow } = setupTree()
    const user = userEvent.setup()
    renderRoutes(routes, `/p/${loopNow.name}`)
    const nav = sidebar()
    expect(await itemsOf(user, await within(nav).findByRole('button', { name: 'Actions for loop-now-web' }))).toEqual(['Folder', 'Config', 'Inbox', '—', 'Change avatar'])
    expect(await itemsOf(user, await within(nav).findByRole('button', { name: 'Actions for notes-writer' }))).toEqual(['Folder', 'Config', 'Inbox', '—', 'Change avatar'])
    expect(await itemsOf(user, within(nav).getByRole('button', { name: 'Actions for sandbox' }))).toEqual(['Tasks', 'Project folder', 'Project settings', '—', 'New Agent', 'New drawing'])
  })

  it.each([
    ['the drawer of a phone', actAsPhone],
    ['the drawer of a narrow window on a computer', actAsComputer],
  ])('%s offers them for Agents, platform Agents and projects', async (_, actAs) => {
    actAs()
    const { loopNow } = setupTree()
    const user = userEvent.setup()
    renderRoutes(routes, `/p/${loopNow.name}`)
    if (actAs === actAsComputer) await user.click(await screen.findByRole('button', { name: 'Open navigation' }))
    const drawer = actAs === actAsPhone ? await openPhoneDrawer(user) : await screen.findByRole('dialog', { name: 'Main navigation' })
    for (const name of ['loop-now-web', 'notes-writer', 'sandbox']) {
      const items = await itemsOf(user, await within(drawer).findByRole('button', { name: `Actions for ${name}` }))
      expect(items.slice(-3)).toEqual(MOVES)
    }
  })

  describe('by keyboard, with the focus on a row', () => {
    const said = () => sidebar().querySelector('[aria-live="polite"][data-moved]')!

    it('⌥↓ and ⌥↑ move an Agent by one place, keep the focus and say the new place; at the ends nothing happens', async () => {
      actAsComputer()
      const { state, loopNow, web, main, verify } = setupTree()
      const user = userEvent.setup()
      const { router } = renderRoutes(routes, `/p/${loopNow.name}`)
      const list = await within(sidebar()).findByRole('list', { name: t.shell.tree.projectAgents('loop-now') })
      const row = await within(list).findByRole('link', { name: /^loop-now-web/ })
      expect(row).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown')
      const puts = () => state.requests.filter((r) => r.method === 'PUT')
      act(() => row.focus())
      await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
      expect(said()).toBeEmptyDOMElement()

      await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
      await waitFor(() => expect(names(list)).toEqual(['loop-now-main', 'loop-now-web', 'loop-now-verify']))
      expect(said()).toHaveTextContent('loop-now-web is now 2 of 3')
      expect(within(list).getByRole('link', { name: /^loop-now-web/ })).toHaveFocus()
      await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
      await waitFor(() => expect(names(list)).toEqual(['loop-now-main', 'loop-now-verify', 'loop-now-web']))
      expect(said()).toHaveTextContent('loop-now-web is now 3 of 3')
      await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
      await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
      await waitFor(() => expect(names(list)).toEqual(['loop-now-main', 'loop-now-web', 'loop-now-verify']))
      expect(within(list).getByRole('link', { name: /^loop-now-web/ })).toHaveFocus()
      await waitFor(() =>
        expect(puts().map((r) => r.body)).toEqual([
          { agentIds: [main.id, web.id, verify.id] },
          { agentIds: [main.id, verify.id, web.id] },
          { agentIds: [main.id, web.id, verify.id] },
        ]),
      )
      expect(router.state.location.pathname).toBe('/p/loop-now')

      // Without ⌥, or with another key beside it, the arrows are not for the row.
      await user.keyboard('{ArrowDown}{Shift>}{Alt>}{ArrowDown}{/Alt}{/Shift}')
      expect(puts()).toHaveLength(3)
    })

    it('moves a platform Agent and a project too', async () => {
      const { state, sandbox, loopNow, openDesign, notes, digest } = setupTree()
      const user = userEvent.setup()
      renderRoutes(routes, '/')
      const platform = await within(sidebar()).findByRole('list', { name: 'Platform Agents' })
      act(() => within(platform).getByRole('link', { name: /^daily-digest/ }).focus())
      await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
      await waitFor(() => expect(state.requests).toContainEqual({ method: 'PUT', path: '/api/v1/platform/agents/order', body: { agentIds: [digest.id, notes.id] } }))

      const projects = within(sidebar()).getByRole('list', { name: 'Projects' })
      const row = within(projects).getByRole('link', { name: 'sandbox' })
      expect(row).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown')
      act(() => row.focus())
      await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
      await waitFor(() => expect(names(projects)).toEqual(['test-project', 'loop-now', 'sandbox', 'open-design']))
      expect(said()).toHaveTextContent('sandbox is now 3 of 4')
      expect(within(projects).getByRole('link', { name: 'sandbox' })).toHaveFocus()
      await waitFor(() => expect(state.requests).toContainEqual({ method: 'PUT', path: '/api/v1/projects/order', body: { projectIds: [defaultProject.id, loopNow.id, sandbox.id, openDesign.id] } }))
    })

    it('pressed faster than the server answers, every press counts and the last order stays', async () => {
      const { state, loopNow, openDesign, sandbox } = setupTree()
      const waiting: (() => void)[] = []
      const orders: string[][] = []
      server.use(
        http.put(apiUrl('/projects/order'), async ({ request }) => {
          const { projectIds } = (await request.json()) as { projectIds: string[] }
          orders.push(projectIds)
          await new Promise<void>((resolve) => waiting.push(resolve))
          state.projects = projectIds.map((id) => state.projects.find((project) => project.id === id)!)
          return HttpResponse.json({ projects: state.projects })
        }),
      )
      const user = userEvent.setup()
      renderRoutes(routes, '/')
      const projects = await within(sidebar()).findByRole('list', { name: 'Projects' })
      act(() => within(projects).getByRole('link', { name: 'test-project' }).focus())
      await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
      await waitFor(() => expect(names(projects)).toEqual(['loop-now', 'test-project', 'open-design', 'sandbox']))
      await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
      await waitFor(() => expect(names(projects)).toEqual(['loop-now', 'open-design', 'test-project', 'sandbox']))

      // The first answer comes only now, with the order the first press asked for.
      await waitFor(() => expect(waiting).toHaveLength(1))
      waiting[0]()
      await waitFor(() => expect(waiting).toHaveLength(2))
      expect(names(projects)).toEqual(['loop-now', 'open-design', 'test-project', 'sandbox'])
      waiting[1]()
      await waitFor(() => expect(state.projects.map(({ name }) => name)).toEqual(['loop-now', 'open-design', 'test-project', 'sandbox']))
      expect(orders).toEqual([
        [loopNow.id, defaultProject.id, openDesign.id, sandbox.id],
        [loopNow.id, openDesign.id, defaultProject.id, sandbox.id],
      ])
      expect(names(projects)).toEqual(['loop-now', 'open-design', 'test-project', 'sandbox'])
    })

    it('does nothing while the server cannot be reached', async () => {
      const reachable = vi.spyOn(reachability, 'isReachable').mockReturnValue(false)
      onTestFinished(() => reachable.mockRestore())
      const { state } = setupTree()
      const user = userEvent.setup()
      renderRoutes(routes, '/')
      const projects = await within(sidebar()).findByRole('list', { name: 'Projects' })
      act(() => within(projects).getByRole('link', { name: 'sandbox' }).focus())
      await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
      expect(said()).toBeEmptyDOMElement()
      expect(state.requests.filter((r) => r.method === 'PUT')).toHaveLength(0)
    })
  })
})
