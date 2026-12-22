import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { routes } from '@/app/routes'
import { apiUrl, context, defaultProject, makeAgent, makeProject, toListItem } from '@/test/api'
import { agentParty, consoleParty, makeInboxMessage, pendingOf } from '@/test/inbox'
import { projectBackend } from '@/test/projects'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { sidebar, userMenuButton } from '@/test/shell'
import { emptyStatsFixture } from '@/test/stats-fixture'
import { makeTaskDetail, taskListHandler } from '@/test/tasks'
import { SIDEBAR_EXPANDED_PROJECTS_KEY } from './sidebar-tree-state'

function setupTree() {
  const loopNow = makeProject({ name: 'loop-now' })
  const openDesign = makeProject({ name: 'open-design' })
  const emptyProj = makeProject({ name: 'sandbox' })

  const defaultAgent = makeAgent({ name: 'default-helper', projectId: defaultProject.id })
  const webAgent = makeAgent({ name: 'loop-now-web', projectId: loopNow.id, runtime: 'claude-code', model: { provider: 'claude-code', modelId: 'sonnet' } })
  const mainAgent = makeAgent({ name: 'loop-now-main', projectId: loopNow.id, busy: true })
  const designAgent = makeAgent({ name: 'design-critic', projectId: openDesign.id })
  const platformNotes = makeAgent({ name: 'notes-writer', scope: 'platform', projectId: null })
  const platformDigest = makeAgent({ name: 'daily-digest', scope: 'platform', projectId: null })

  const backend = projectBackend({
    projects: [defaultProject, loopNow, openDesign, emptyProj],
    agents: [defaultAgent, webAgent, mainAgent, designAgent, platformNotes, platformDigest],
  })
  server.use(
    ...backend.handlers,
    http.get(apiUrl('/usage'), () => HttpResponse.json({ from: null, to: null, rows: [] })),
    http.get(apiUrl('/anomalies'), () => HttpResponse.json({ items: [], total: 0, nextCursor: null })),
  )
  return {
    ...backend,
    loopNow,
    openDesign,
    emptyProj,
    defaultAgent,
    webAgent,
    mainAgent,
    designAgent,
    platformNotes,
    platformDigest,
  }
}

describe('Codex-style sidebar tree', () => {
  it('renders all projects and Platform Agents separately with aggregated Overview/Tasks badges and no ScopeSwitcher', async () => {
    const { loopNow, openDesign, webAgent, designAgent } = setupTree()
    const q1 = makeInboxMessage({ from: agentParty(webAgent), to: consoleParty, text: 'Approve deploy?' })
    const q2 = makeInboxMessage({ from: agentParty(designAgent), to: consoleParty, text: 'Check palette?' })
    const pending = pendingOf([q1, q2], (msg) => (msg.from.id === webAgent.id ? loopNow.id : openDesign.id))
    pending.byTask = [{ taskId: crypto.randomUUID(), projectId: loopNow.id, questions: 1, unread: 0 }]

    server.use(
      http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pending)),
      http.get(apiUrl(`/projects/${loopNow.id}/tasks/counts`), () => HttpResponse.json({ preparing: 0, running: 2, waiting: 0, blocked: 0 })),
      http.get(apiUrl(`/projects/${openDesign.id}/tasks/counts`), () => HttpResponse.json({ preparing: 0, running: 1, waiting: 0, blocked: 0 })),
    )

    renderRoutes(routes, '/')
    const nav = sidebar()

    // No ScopeSwitcher button remains anywhere in the sidebar.
    expect(within(nav).queryByRole('button', { name: /Switch scope/i })).toBeNull()

    // Top Overview & Tasks aggregate across all projects.
    const overviewLink = within(nav).getByRole('link', { name: /^Overview/ })
    expect(overviewLink).toHaveAttribute('href', '/')
    expect(overviewLink).toHaveAttribute('aria-current', 'page')
    await waitFor(() => expect(overviewLink).toHaveTextContent('2'))

    const tasksLink = within(nav).getByRole('link', { name: /^Tasks/ })
    expect(tasksLink).toHaveAttribute('href', '/tasks')
    await waitFor(() => {
      expect(tasksLink).toHaveTextContent('3 tasks in progress (3 running)')
      expect(tasksLink).toHaveTextContent('1')
    })

    // All projects appear under the Projects group.
    const projectsList = await within(nav).findByRole('list', { name: 'Projects' })
    for (const name of ['test-project', 'loop-now', 'open-design', 'sandbox']) {
      expect(within(projectsList).getByRole('link', { name })).toBeInTheDocument()
    }

    // Platform Agents appear in their own group, outside any project.
    const platformList = await within(nav).findByRole('list', { name: 'Platform Agents' })
    expect(await within(platformList).findByRole('link', { name: /^notes-writer/ })).toBeInTheDocument()
    expect(within(platformList).getByRole('link', { name: /^daily-digest/ })).toBeInTheDocument()
  })

  it('keeps the logo, search, Overview, Tasks and account fixed; only the tree below scrolls, with a hairline once scrolled', async () => {
    setupTree()
    renderRoutes(routes, '/')
    const nav = sidebar()
    const projectsList = await within(nav).findByRole('list', { name: 'Projects' })
    const platformList = await within(nav).findByRole('list', { name: 'Platform Agents' })

    const scroller = nav.querySelector<HTMLElement>('[data-sidebar-scroll]')
    expect(scroller).not.toBeNull()
    if (!scroller) return
    expect(scroller).toHaveClass('overflow-y-auto')
    // The tree is the only scrolling part of the sidebar.
    expect(nav.querySelectorAll('.overflow-y-auto')).toHaveLength(1)
    expect(scroller).toContainElement(projectsList)
    expect(scroller).toContainElement(platformList)

    const overviewLink = within(nav).getByRole('link', { name: /^Overview/ })
    const tasksLink = within(nav).getByRole('link', { name: /^Tasks/ })
    for (const fixed of [overviewLink, tasksLink, within(nav).getByRole('searchbox'), userMenuButton(nav)]) {
      expect(scroller).not.toContainElement(fixed)
    }
    // Overview and Tasks come before the tree, so focus order stays logo, search, Overview, Tasks, tree, account.
    expect(tasksLink.compareDocumentPosition(scroller) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    const pinned = nav.querySelector<HTMLElement>('[data-sidebar-pinned]')
    expect(pinned).toContainElement(overviewLink)
    expect(pinned).toContainElement(tasksLink)
    expect(pinned).not.toHaveAttribute('data-scrolled')

    scroller.scrollTop = 120
    fireEvent.scroll(scroller)
    await waitFor(() => expect(pinned).toHaveAttribute('data-scrolled', 'true'))

    scroller.scrollTop = 0
    fireEvent.scroll(scroller)
    await waitFor(() => expect(pinned).not.toHaveAttribute('data-scrolled'))
  })

  it('defaults to expanded for the current page project and collapsed for the rest, persists expand/collapse, and chevron never navigates', async () => {
    const { loopNow, openDesign } = setupTree()
    const user = userEvent.setup()
    const { router, unmount } = renderRoutes(routes, `/p/${encodeURIComponent(loopNow.name)}`)
    const nav = sidebar()

    // Current page project starts expanded; others start collapsed.
    const loopToggle = await within(nav).findByRole('button', { name: 'Collapse loop-now' })
    expect(loopToggle).toHaveAttribute('aria-expanded', 'true')
    expect(loopToggle).toHaveAttribute('aria-controls')
    expect(await within(nav).findByRole('link', { name: /loop-now-web/ })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: /loop-now-main/ })).toBeInTheDocument()

    const designToggle = within(nav).getByRole('button', { name: 'Expand open-design' })
    expect(designToggle).toHaveAttribute('aria-expanded', 'false')
    expect(within(nav).queryByRole('link', { name: /design-critic/ })).toBeNull()

    // Clicking chevron expands open-design without changing the URL.
    await user.click(designToggle)
    expect(await within(nav).findByRole('link', { name: /design-critic/ })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: 'Collapse open-design' })).toHaveAttribute('aria-expanded', 'true')
    expect(router.state.location.pathname).toBe(`/p/${encodeURIComponent(loopNow.name)}`)

    // Clicking chevron on the active project collapses it without navigating or bouncing back open.
    await user.click(loopToggle)
    expect(within(nav).getByRole('button', { name: 'Expand loop-now' })).toHaveAttribute('aria-expanded', 'false')
    expect(within(nav).queryByRole('link', { name: /loop-now-web/ })).toBeNull()
    expect(router.state.location.pathname).toBe(`/p/${encodeURIComponent(loopNow.name)}`)

    // Persisted in localStorage and restored on reload.
    const saved = JSON.parse(window.localStorage.getItem(SIDEBAR_EXPANDED_PROJECTS_KEY) ?? '[]') as string[]
    expect(saved).toContain(openDesign.id)
    expect(saved).not.toContain(loopNow.id)
    unmount()

    renderRoutes(routes, '/')
    expect(await within(sidebar()).findByRole('button', { name: 'Collapse open-design' })).toHaveAttribute('aria-expanded', 'true')
    expect(await within(sidebar()).findByRole('link', { name: /design-critic/ })).toBeInTheDocument()
    expect(within(sidebar()).getByRole('button', { name: 'Expand loop-now' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('clicking a project name opens Project Home; opening an Agent auto-expands its project and scrolls it into view', async () => {
    const { loopNow, webAgent } = setupTree()
    // Start with all projects collapsed in localStorage.
    window.localStorage.setItem(SIDEBAR_EXPANDED_PROJECTS_KEY, JSON.stringify([]))
    const scrollSpy = vi.fn()
    HTMLElement.prototype.scrollIntoView = scrollSpy

    const user = userEvent.setup()
    const { router, unmount } = renderRoutes(routes, '/')
    const nav = sidebar()
    const projectLink = await within(nav).findByRole('link', { name: 'loop-now' })
    expect(within(nav).getByRole('button', { name: 'Expand loop-now' })).toHaveAttribute('aria-expanded', 'false')

    // Click project name -> navigates to /p/loop-now (Project Home) and auto-expands loop-now.
    await user.click(projectLink)
    await waitFor(() => expect(router.state.location.pathname).toBe('/p/loop-now'))
    expect(await screen.findByRole('navigation', { name: 'loop-now sections' })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'loop-now' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('button', { name: 'Collapse loop-now' })).toHaveAttribute('aria-expanded', 'true')
    unmount()

    // Collapse loop-now again, then open an Agent URL directly -> auto-expands and scrolls active Agent row into view.
    window.localStorage.setItem(SIDEBAR_EXPANDED_PROJECTS_KEY, JSON.stringify([]))
    scrollSpy.mockClear()
    renderRoutes(routes, `/p/${encodeURIComponent(loopNow.name)}/agents/${webAgent.id}/chat`)
    const agentLink = await within(sidebar()).findByRole('link', { name: /loop-now-web/ })
    await waitFor(() => expect(agentLink).toHaveAttribute('aria-current', 'page'))
    expect(within(sidebar()).getByRole('button', { name: 'Collapse loop-now' })).toHaveAttribute('aria-expanded', 'true')
    await waitFor(() => expect(scrollSpy).toHaveBeenCalled())
  })

  it('supports project hover/focus actions (+ New Agent, ⋯ menu with Escape focus return), Projects +, and Platform Agents +', async () => {
    const { loopNow } = setupTree()
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, '/')
    const nav = sidebar()

    // Projects "+" opens CreateProjectDialog.
    await user.click(await within(nav).findByRole('button', { name: 'New project' }))
    expect(await screen.findByRole('dialog', { name: 'New project' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New project' })).toBeNull())

    // Project row "+" opens CreateAgentDialog for that project.
    await user.click(within(nav).getByRole('button', { name: 'New Agent in loop-now' }))
    expect(await screen.findByRole('dialog', { name: 'New Agent' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New Agent' })).toBeNull())

    // Project row "⋯" opens a menu; Escape closes it and returns focus to the trigger.
    const moreButton = within(nav).getByRole('button', { name: 'Actions for loop-now' })
    await user.click(moreButton)
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: 'Tasks' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Project folder' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Project settings' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'New Agent' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(moreButton).toHaveFocus()

    // Selecting "Tasks" navigates to that project's Tasks tab.
    await user.click(moreButton)
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Tasks' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${encodeURIComponent(loopNow.name)}/tasks`))

    // Platform Agents "+" opens CreateAgentDialog.
    await user.click(within(nav).getByRole('button', { name: 'New platform Agent' }))
    expect(await screen.findByRole('dialog', { name: 'New Agent' })).toBeInTheDocument()
  })

  it('search filters the whole tree and temporarily expands collapsed projects with matching Agents without mutating saved state', async () => {
    setupTree()
    window.localStorage.setItem(SIDEBAR_EXPANDED_PROJECTS_KEY, JSON.stringify([]))
    const user = userEvent.setup()
    renderRoutes(routes, '/')
    const nav = sidebar()
    await within(nav).findByRole('link', { name: 'open-design' })
    expect(within(nav).queryByRole('link', { name: /design-critic/ })).toBeNull()

    const search = within(nav).getByRole('searchbox', { name: 'Search projects and Agents' })
    await user.type(search, 'critic')

    // Collapsed project open-design visually expands to reveal design-critic; unrelated projects hide.
    expect(await within(nav).findByRole('link', { name: /design-critic/ })).toBeInTheDocument()
    expect(within(nav).queryByRole('link', { name: 'sandbox' })).toBeNull()
    expect(window.localStorage.getItem(SIDEBAR_EXPANDED_PROJECTS_KEY)).toBe('[]')

    // Clearing search restores the collapsed state.
    await user.clear(search)
    await waitFor(() => expect(within(nav).queryByRole('link', { name: /design-critic/ })).toBeNull())

    // Searching a platform Agent filters Platform Agents too.
    await user.type(search, 'daily-digest')
    expect(await within(nav).findByRole('link', { name: /daily-digest/ })).toBeInTheDocument()
    expect(within(nav).queryByRole('link', { name: /notes-writer/ })).toBeNull()

    // No match anywhere shows a status message.
    await user.clear(search)
    await user.type(search, 'zzz-no-match')
    const emptyMsg = await within(nav).findByText('No matching projects or Agents')
    expect(emptyMsg).toHaveAttribute('role', 'status')
  })

  it('bottom-left user row shows signed-in account or computer name + Not signed in, and opens upward menu with Settings, Remote access, Appearance, Platform links, and Escape focus return', async () => {
    setupTree()
    server.use(
      http.get(apiUrl('/relay-account'), () =>
        HttpResponse.json({
          relayUrl: 'https://relay.loop-now.app',
          signedIn: true,
          accountId: 'c73ac00f-1d2e-4f5a-8b9c-0d1e2f3a4b5c',
          account: { email: 'alice@example.com', name: null },
          signedInAt: '2026-11-29T10:00:00Z',
          signIn: null,
          error: null,
        }),
      ),
      http.get(apiUrl('/health'), () =>
        HttpResponse.json(
          { ok: true, database: { ok: true, error: null, walBytes: { data: 0, events: 0 }, walWarning: false } },
          { headers: { 'Loop-Now-Version': '0.3.8' } },
        ),
      ),
    )

    const user = userEvent.setup()
    const { router, unmount } = renderRoutes(routes, '/')
    const nav = sidebar()

    // Without a name, the row shows the email masked (it stays on screen), never the account id.
    const accountTrigger = await within(nav).findByRole('button', { name: /al\*\*\*@example\.com/ })
    expect(accountTrigger).toHaveTextContent('Loop Now account · Local online')
    expect(accountTrigger).not.toHaveTextContent('c73ac00f')
    expect(accountTrigger).toHaveTextContent(/^A/)

    await user.click(accountTrigger)
    const menu = await screen.findByRole('menu')
    // The opened menu shows the full email.
    expect(within(menu).getByText('alice@example.com')).toBeInTheDocument()
    expect(within(menu).getByText('Signed in to Loop Now account')).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: /Settings/ })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: /^Remote access/ })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: /Appearance/ })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Plugin market' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Skills library' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Stats' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'External identities' })).toBeInTheDocument()
    expect(within(menu).getByText(/Connected to local service · v0\.3\.8/)).toBeInTheDocument()

    // Escape closes menu and returns focus to trigger.
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(accountTrigger).toHaveFocus()

    // Selecting a Platform item navigates to that route.
    await user.click(accountTrigger)
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Skills library' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/skills'))
    unmount()

    // Signed-out state shows computer name and "Not signed in".
    server.use(
      http.get(apiUrl('/computer'), () => HttpResponse.json({ name: 'Studio Mac', defaultName: 'Studio Mac', custom: false })),
      http.get(apiUrl('/relay-account'), () =>
        HttpResponse.json({
          relayUrl: 'https://relay.loop-now.app',
          signedIn: false,
          accountId: null,
          account: null,
          signedInAt: null,
          signIn: null,
          error: null,
        }),
      ),
    )
    renderRoutes(routes, '/')
    const signedOutTrigger = await within(sidebar()).findByRole('button', { name: /Studio Mac/ })
    expect(signedOutTrigger).toHaveTextContent('Not signed in to Loop Now')
    await user.click(signedOutTrigger)
    expect(within(await screen.findByRole('menu')).getByText('Not signed in to Loop Now')).toBeInTheDocument()
  })

  it('the user row shows the account name first, then the masked email, then "Loop Now account", never the id, isolated as bidi text', async () => {
    setupTree()
    let profile: { email: string | null; name: string | null } | null = { email: 'alice@example.com', name: 'Alice Liddell' }
    server.use(
      http.get(apiUrl('/relay-account'), () =>
        HttpResponse.json({
          relayUrl: 'https://relay.loop-now.app',
          signedIn: true,
          accountId: 'c73ac00f-1d2e-4f5a-8b9c-0d1e2f3a4b5c',
          account: profile,
          signedInAt: '2026-11-29T10:00:00Z',
          signIn: null,
          error: null,
        }),
      ),
    )
    const user = userEvent.setup()

    // Name and email: the row shows the name; the menu shows the name with the full email under it.
    let view = renderRoutes(routes, '/')
    let trigger = await within(sidebar()).findByRole('button', { name: /Alice Liddell/ })
    expect(trigger).not.toHaveTextContent('alice')
    expect(trigger).not.toHaveTextContent('c73ac00f')
    expect(within(trigger).getByText('Alice Liddell').tagName).toBe('BDI')
    await user.click(trigger)
    let menu = await screen.findByRole('menu')
    expect(within(menu).getByText('Alice Liddell').tagName).toBe('BDI')
    expect(within(menu).getByText('alice@example.com').tagName).toBe('BDI')
    expect(within(menu).queryByText(/c73ac00f/)).toBeNull()
    await user.keyboard('{Escape}')
    view.unmount()

    // A right-to-left name stays isolated from the text around it.
    profile = { email: null, name: 'מרים כהן' } // check-english: zh (a right-to-left name tests the bidi isolation)
    view = renderRoutes(routes, '/')
    trigger = await within(sidebar()).findByRole('button', { name: /מרים כהן/ }) // check-english: zh (as above)
    expect(within(trigger).getByText('מרים כהן').tagName).toBe('BDI') // check-english: zh (as above)
    await user.click(trigger)
    menu = await screen.findByRole('menu')
    expect(within(menu).getByText('Signed in to Loop Now account')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    view.unmount()

    // Neither: "Loop Now account", with the initial L.
    profile = { email: null, name: null }
    view = renderRoutes(routes, '/')
    trigger = await within(sidebar()).findByRole('button', { name: 'Account and settings: Loop Now account' })
    expect(trigger).toHaveTextContent(/^LLoop Now account/)
    expect(trigger).not.toHaveTextContent('c73ac00f')
    view.unmount()

    // A relay that never reported the account: the same.
    profile = null
    renderRoutes(routes, '/')
    trigger = await within(sidebar()).findByRole('button', { name: 'Account and settings: Loop Now account' })
    await user.click(trigger)
    menu = await screen.findByRole('menu')
    expect(within(menu).getAllByText('Loop Now account').length).toBeGreaterThan(0)
    expect(within(menu).queryByText(/c73ac00f/)).toBeNull()
  })

  it('on the remote door, neither the user row nor the opened account menu header claims Not signed in', async () => {
    setupTree()
    let localOnlyHits = 0
    server.use(
      http.get(apiUrl('/context'), () => HttpResponse.json({ ...context, door: 'remote' })),
      http.get(apiUrl('/relay-account'), () => {
        localOnlyHits++
        return HttpResponse.json({ error: { code: 'local_only', message: 'Local only' } }, { status: 403 })
      }),
      http.get(apiUrl('/computer'), () => {
        localOnlyHits++
        return HttpResponse.json({ error: { code: 'local_only', message: 'Local only' } }, { status: 403 })
      }),
      http.get(apiUrl('/relay/hosts'), () =>
        HttpResponse.json({
          hosts: [
            {
              id: 'host-1',
              name: 'Office Mac',
              hostname: 'office.loop-now.app',
              url: 'https://office.loop-now.app',
              online: true,
              self: true,
              lastSeenAt: null,
            },
          ],
        }),
      ),
    )
    const user = userEvent.setup()
    renderRoutes(routes, '/')
    const remoteTrigger = await within(sidebar()).findByRole('button', { name: /Office Mac/ })
    await waitFor(() => expect(remoteTrigger).toHaveTextContent('Connected'))
    expect(remoteTrigger).not.toHaveTextContent('Not signed in to Loop Now')
    await user.click(remoteTrigger)
    const remoteMenu = await screen.findByRole('menu')
    expect(within(remoteMenu).getByText('Office Mac')).toBeInTheDocument()
    expect(within(remoteMenu).getByText('Connected')).toBeInTheDocument()
    expect(within(remoteMenu).queryByText('Not signed in to Loop Now')).toBeNull()
    expect(localOnlyHits).toBe(0)
  })

  it('redirects old URLs (/?project=<name>, /agents, /agents/:id/chat) and serves /tasks directly', async () => {
    const { loopNow, webAgent } = setupTree()
    const detail = makeTaskDetail(loopNow.id, loopNow.name)
    server.use(
      http.get(apiUrl(`/projects/${loopNow.id}/tasks`), () => HttpResponse.json({ tasks: [detail.task], nextCursor: null })),
      taskListHandler([detail.task]),
      http.get(apiUrl(`/projects/${loopNow.id}/agents`), () => HttpResponse.json({ agents: [toListItem(webAgent)] })),
    )

    // /?project=loop-now -> /p/loop-now
    const r1 = renderRoutes(routes, '/?project=loop-now')
    await waitFor(() => expect(r1.router.state.location.pathname).toBe('/p/loop-now'))
    r1.unmount()

    // /agents -> default project's Agents route
    const r2 = renderRoutes(routes, '/agents')
    await waitFor(() => expect(r2.router.state.location.pathname).toMatch(/^\/p\/test-project\/agents/))
    r2.unmount()

    // /agents/:id/chat#run-1 -> /p/loop-now/agents/:id/chat#run-1
    const r3 = renderRoutes(routes, `/agents/${webAgent.id}/chat#run-1`)
    await waitFor(() => expect(r3.router.state.location.pathname).toBe(`/p/loop-now/agents/${webAgent.id}/chat`))
    expect(r3.router.state.location.hash).toBe('#run-1')
    r3.unmount()

    // /tasks -> all-projects tasks list directly
    renderRoutes(routes, '/tasks')
    expect(await screen.findByRole('link', { name: detail.task.title })).toBeInTheDocument()
  })

  it('renders the same tree and bottom user menu inside the phone drawer and closes the drawer on navigation', async () => {
    setupTree()
    server.use(http.get(apiUrl('/stats'), () => HttpResponse.json(emptyStatsFixture())))
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, '/')
    await within(sidebar()).findByRole('link', { name: 'loop-now' })

    await user.click(screen.getByRole('button', { name: 'Open navigation' }))
    const drawer = await screen.findByRole('dialog', { name: 'Main navigation' })
    expect(within(drawer).getByRole('link', { name: 'loop-now' })).toBeInTheDocument()
    // Same rule in the drawer: Overview and Tasks stay above the scrolling tree.
    const drawerScroller = drawer.querySelector<HTMLElement>('[data-sidebar-scroll]')
    expect(drawerScroller).toContainElement(within(drawer).getByRole('link', { name: 'loop-now' }))
    expect(drawerScroller).not.toContainElement(within(drawer).getByRole('link', { name: /^Overview/ }))
    expect(drawerScroller).not.toContainElement(within(drawer).getByRole('link', { name: /^Tasks/ }))
    const userBtn = await within(drawer).findByRole('button', { name: /Test Mac/ })
    await user.click(userBtn)
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Stats' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/stats'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Main navigation' })).toBeNull())
  })
})
