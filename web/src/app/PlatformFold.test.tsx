import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { routes } from '@/app/routes'
import type { Schemas } from '@/api/client'
import { defaultProject, makeAgent } from '@/test/api'
import { agentParty, consoleParty, externalParty, fakeInbox, makeIdentity, makeInboxMessage } from '@/test/inbox'
import { projectBackend } from '@/test/projects'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { actAsPhone, openPhoneDrawer, sidebar } from '@/test/shell'
import { PLATFORM_FOLDED_KEY, resetPlatformFoldForTest } from './left-side/use-platform-fold'

const NAMES = ['notes-writer', 'daily-digest', 'watcher']

function setup({ names = NAMES, asks }: { names?: string[]; asks?: 'platform' | 'project' | 'external' | 'message' } = {}) {
  const agents = names.map((name) => makeAgent({ name, scope: 'platform', projectId: null }))
  const helper = makeAgent({ name: 'helper', projectId: defaultProject.id })
  const backend = projectBackend({ projects: [defaultProject], agents: [helper, ...agents] })
  const from = asks === 'project' ? agentParty(helper) : asks === 'external' ? externalParty(makeIdentity()) : agents[0] && agentParty(agents[0])
  const question: Schemas['InboxMessage']['question'] = { options: [{ id: '1', label: 'Yes' }], expiresAt: '2099-01-01T00:00:00Z', state: 'open', answer: null }
  const inbox = fakeInbox({
    messages: asks ? [makeInboxMessage({ from, to: consoleParty, text: 'Shall I?', ...(asks === 'message' ? {} : { question }) })] : [],
    projectOf: () => (asks === 'project' ? defaultProject.id : null),
  })
  server.use(...inbox.handlers, ...backend.handlers)
  return { agents, helper, backend }
}

// The page is loaded again: what the browser keeps stays, what the page held is gone.
const reload = (unmount: () => void) => {
  unmount()
  resetPlatformFoldForTest()
}

const fold = (nav: HTMLElement) => within(nav).findByRole('button', { name: 'Collapse Platform Agents' })
const unfold = (nav: HTMLElement) => within(nav).findByRole('button', { name: 'Expand Platform Agents' })
const list = (nav: HTMLElement) => within(nav).queryByRole('list', { name: 'Platform Agents' })
const count = (nav: HTMLElement) => nav.querySelector('[data-platform-count]')
const waits = (nav: HTMLElement) => nav.querySelector('[data-platform-waits]')

describe('the platform Agents on the left side of a computer', () => {
  it('are open at first; a click on their heading folds and unfolds them, and a reload keeps it', async () => {
    setup()
    const user = userEvent.setup()
    const { router, unmount } = renderRoutes(routes, '/skills')
    const button = await fold(sidebar())
    expect(button).toHaveAttribute('aria-expanded', 'true')
    await within(sidebar()).findByRole('link', { name: /^watcher/ })
    expect(document.getElementById(button.getAttribute('aria-controls')!)).toContainElement(list(sidebar()))
    expect(count(sidebar())).toBeNull()

    await user.click(button)
    expect(await unfold(sidebar())).toHaveAttribute('aria-expanded', 'false')
    expect(list(sidebar())).toBeNull()
    expect(count(sidebar())).toHaveTextContent(/^3$/)
    expect(count(sidebar())).toHaveAttribute('title', '3 Agents')
    expect(waits(sidebar())).toBeNull()
    expect(within(sidebar()).getByRole('heading', { name: 'Platform Agents' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/skills')

    reload(unmount)
    const again = renderRoutes(routes, '/skills')
    await user.click(await unfold(sidebar()))
    expect(list(sidebar())).toBeInTheDocument()
    reload(again.unmount)
    renderRoutes(routes, '/skills')
    expect(await fold(sidebar())).toBeInTheDocument()
  })

  it('fold with Enter and Space, and “+” does not fold them', async () => {
    setup()
    const user = userEvent.setup()
    renderRoutes(routes, '/skills')
    ;(await fold(sidebar())).focus()
    await user.keyboard('{Enter}')
    expect(await unfold(sidebar())).toHaveFocus()
    await user.keyboard(' ')
    expect(await fold(sidebar())).toHaveFocus()
    await user.click(within(sidebar()).getByRole('button', { name: 'New platform Agent' }))
    expect(await screen.findByRole('dialog', { name: 'New Agent' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(await fold(sidebar())).toBeInTheDocument()
  })

  it.each([
    ['platform', true],
    ['project', false],
    ['external', false],
    ['message', false],
  ] as const)('folded, with something from: %s; the amber dot is there: %s', async (asks, dot) => {
    setup({ asks })
    window.localStorage.setItem(PLATFORM_FOLDED_KEY, 'true')
    renderRoutes(routes, '/skills')
    await unfold(sidebar())
    await waitFor(() => expect(count(sidebar())).toHaveTextContent('3'))
    // The block of what waits comes from the same answer of the server.
    await within(sidebar()).findByText(/Shall I\?/)
    if (dot) expect(waits(sidebar())).toHaveTextContent('Something in it waits for you')
    else expect(waits(sidebar())).toBeNull()
  })

  it('going to the page of one opens them, once: folded there they stay folded, also after a reload', async () => {
    HTMLElement.prototype.scrollIntoView = vi.fn()
    const { agents } = setup()
    window.localStorage.setItem(PLATFORM_FOLDED_KEY, 'true')
    const user = userEvent.setup()
    const page = (index: number) => `/platform/agents/${agents[index].id}`
    const { router, unmount } = renderRoutes(routes, '/skills')
    await unfold(sidebar())

    await act(() => router.navigate(`${page(1)}/chat`))
    const row = await within(sidebar()).findByRole('link', { name: /^daily-digest/ })
    expect(row).toHaveAttribute('aria-current', 'page')
    await waitFor(() => expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts).toContain(row))

    await user.click(await fold(sidebar()))
    await act(() => router.navigate(`${page(1)}/config`))
    expect(await unfold(sidebar())).toBeInTheDocument()
    reload(unmount)
    const again = renderRoutes(routes, `${page(1)}/chat`)
    expect(await unfold(sidebar())).toBeInTheDocument()

    await act(() => again.router.navigate(`${page(2)}/chat`))
    expect(await fold(sidebar())).toBeInTheDocument()
    await user.click(await fold(sidebar()))
    // Away and back is going there anew.
    await act(() => again.router.navigate('/skills'))
    await act(() => again.router.navigate(`${page(2)}/chat`))
    expect(await fold(sidebar())).toBeInTheDocument()
  })

  it('without any: the words and “+” as before, and no number when folded', async () => {
    setup({ names: [] })
    const user = userEvent.setup()
    renderRoutes(routes, '/skills')
    const button = await fold(sidebar())
    await waitFor(() => expect(document.getElementById(button.getAttribute('aria-controls')!)).toHaveTextContent('No Agents yet.'))
    expect(within(sidebar()).getByRole('button', { name: 'New platform Agent' })).not.toHaveClass('opacity-0')
    await user.click(button)
    expect(count(sidebar())).toBeNull()
  })
})

describe('the platform Agents in the drawer of a phone', () => {
  it('fold and unfold, tell how many there are and whether one waits, and a search shows its hits all the same', async () => {
    setup({ asks: 'platform' })
    actAsPhone()
    const user = userEvent.setup()
    renderRoutes(routes, '/skills')
    const nav = await openPhoneDrawer(user)
    await within(nav).findByRole('link', { name: /watcher/ })
    // The turned arrow lies over the button; without this a tap on it does nothing (jsdom does no layout).
    expect(nav.querySelector('[data-platform-arrow]')).toHaveClass('pointer-events-none')
    await user.click(await fold(nav))
    expect(list(nav)).toBeNull()
    expect(count(nav)).toHaveTextContent(/^3$/)
    await waitFor(() => expect(waits(nav)).toHaveTextContent('Something in it waits for you'))
    expect(window.localStorage.getItem(PLATFORM_FOLDED_KEY)).toBe('true')

    const search = within(nav).getByRole('searchbox')
    await user.type(search, 'digest')
    expect(await within(nav).findByRole('link', { name: /daily-digest/ })).toBeInTheDocument()
    expect(count(nav)).toBeNull()
    expect(window.localStorage.getItem(PLATFORM_FOLDED_KEY)).toBe('true')
    await user.clear(search)
    expect(await unfold(nav)).toBeInTheDocument()
    expect(list(nav)).toBeNull()
  })

  it('opens at the page of one while the drawer is closed, and folded there stays folded when the drawer opens again', async () => {
    const { agents } = setup()
    window.localStorage.setItem(PLATFORM_FOLDED_KEY, 'true')
    actAsPhone()
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, '/skills')
    await act(() => router.navigate(`/platform/agents/${agents[0].id}/chat`))
    await user.click(await fold(await openPhoneDrawer(user)))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull())
    expect(await unfold(await openPhoneDrawer(user))).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await act(() => router.navigate('/skills'))
    await act(() => router.navigate(`/platform/agents/${agents[0].id}/chat`))
    expect(await fold(await openPhoneDrawer(user))).toBeInTheDocument()
  })
})
