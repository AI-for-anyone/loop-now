import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import type { Schemas } from '@/api/client'
import { apiUrl, defaultAgentPath, defaultProject, makeAgent } from '@/test/api'
import { agentParty, consoleParty, makeInboxMessage, summaryOf } from '@/test/inbox'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { actAsPhone, baseHandlers, findPanelTab, openInPanel, panel, sidebar } from '@/test/shell'

type Tab = 'chat' | 'config' | 'folder' | 'inbox'

function setup(tab: Tab = 'chat', { terminal = false, agents = [makeAgent({ name: 'Agent A' })], inbox = [] as Schemas['InboxMessage'][] } = {}) {
  const [agent] = agents
  server.use(
    http.get(apiUrl('/terminal-access'), () => HttpResponse.json({ allowed: terminal, reason: terminal ? null : 'off' })),
    http.get(apiUrl('/terminals'), () => HttpResponse.json({ terminals: [], max: 2 })),
    http.get(apiUrl('/agents/:agentId/folder/entries'), () => HttpResponse.json({ path: '', entries: [], nextCursor: null })),
    http.get(apiUrl('/agents/:agentId/inbox'), () => HttpResponse.json({ messages: inbox.map(summaryOf), nextCursor: null })),
    http.get(apiUrl('/agents/:agentId/inbox/:messageId'), ({ params }) => HttpResponse.json(inbox.find(({ id }) => id === params.messageId))),
    ...baseHandlers(agents),
  )
  const user = userEvent.setup()
  return { user, agent, chatPath: defaultAgentPath(agent.id, 'chat'), ...renderRoutes(routes, defaultAgentPath(agent.id, tab)) }
}

const composer = () => screen.findByRole('textbox', { name: 'Message' })
const hidden = () => screen.queryByRole('region', { name: 'Side panel' }) === null
const tabNames = () => within(within(panel()).getByRole('tablist', { name: 'Side panel tabs' })).getAllByRole('tab').map((tab) => tab.textContent)
const toggle = '{Control>}{Shift>}b{/Shift}{/Control}'

describe("An Agent's pages beside its conversation", () => {
  it.each([
    ['config', 'Config', () => screen.findByRole('region', { name: 'Basics' })],
    ['folder', 'Folder', () => screen.findByRole('tree', { name: 'File tree' })],
    ['inbox', 'Inbox', () => screen.findByText('No Inbox messages yet.')],
  ] as const)('the address of its %s opens it in the panel; the address becomes that of the conversation, with no step back between', async (tab, name, content) => {
    const { router, chatPath } = setup(tab)
    expect(await findPanelTab(name)).toHaveAttribute('aria-selected', 'true')
    expect(panel()).toContainElement(await content())
    expect(await composer()).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(chatPath)
    expect(router.state.historyAction).toBe('REPLACE')
  })

  it('the conversation is the same one before and after, with what is being written in it', async () => {
    const { user, router, agent } = setup()
    const input = await composer()
    await user.type(input, 'Half a sent')
    await openInPanel(user, 'Config')
    await screen.findByRole('region', { name: 'Basics' })
    await act(() => router.navigate(defaultAgentPath(agent.id, 'inbox')))
    await findPanelTab('Inbox')
    expect(input).toBeInTheDocument()
    expect(input).toHaveValue('Half a sent')
  })

  it('a new tab offers the pages, the terminal only where it may be used; the chosen page takes its place, and is never there twice', async () => {
    const { user, unmount } = setup()
    await user.click(await screen.findByRole('button', { name: 'Open side panel' }))
    const cards = () => [...document.querySelectorAll('[data-new-tab] button')].map((card) => card.textContent)
    expect(cards()).toEqual(['FolderSee and edit its files', 'ConfigPrompt, model and tools', 'InboxMessages sent to it'])
    await user.click(screen.getByRole('button', { name: /^Config/ }))
    expect(tabNames()).toEqual(['Config'])
    await openInPanel(user, 'Folder')
    expect(tabNames()).toEqual(['Config', 'Folder'])
    await openInPanel(user, 'Config')
    expect(tabNames()).toEqual(['Config', 'Folder'])
    expect(await findPanelTab('Config')).toHaveAttribute('aria-selected', 'true')
    unmount()

    const other = setup('chat', { terminal: true })
    await other.user.click(await screen.findByRole('button', { name: 'Open side panel' }))
    await waitFor(() => expect(cards()).toHaveLength(4))
    await other.user.click(screen.getByRole('button', { name: /^Terminal/ }))
    expect(await within(panel()).findByRole('button', { name: 'Open a terminal' })).toBeInTheDocument()
  })

  it('hiding keeps the tabs and what is typed in them, and gives the focus back; the shortcut works while writing', async () => {
    const { user } = setup()
    const input = await composer()
    await openInPanel(user, 'Config')
    const name = await screen.findByLabelText('Display name')
    await user.type(name, ' two')
    await user.click(within(panel()).getByRole('button', { name: 'Hide side panel' }))
    expect(hidden()).toBe(true)
    await user.click(input)
    await user.keyboard(toggle)
    expect(tabNames()).toEqual(['Config'])
    expect(screen.getByLabelText('Display name')).toBe(name)
    expect(name).toHaveValue('Agent A two')
    expect(screen.queryByRole('button', { name: 'Open side panel' })).toBeNull()
    await user.keyboard(toggle)
    expect(hidden()).toBe(true)
    expect(input).toHaveFocus()
  })

  it('Escape hides the panel, but not while something is typed in one of the pages', async () => {
    const { user } = setup('config')
    await user.click(await screen.findByLabelText('Display name'))
    await user.keyboard('{Escape}')
    expect(hidden()).toBe(false)
    act(() => panel().focus())
    await user.keyboard('{Escape}')
    expect(hidden()).toBe(true)
  })

  it('asks before a tab with unsaved changes is closed, and not before one without', async () => {
    const { user } = setup('inbox')
    await openInPanel(user, 'Config')
    await user.type(await screen.findByLabelText('Display name'), ' two')
    const close = () => within(panel()).getByRole('button', { name: 'Close Config' })
    await user.click(close())
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('You have unsaved changes')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByLabelText('Display name')).toHaveValue('Agent A two')
    await user.click(close())
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Leave' }))
    expect(tabNames()).toEqual(['Inbox'])

    await openInPanel(user, 'Config')
    expect(await screen.findByLabelText('Display name')).toHaveValue('Agent A')
    await user.click(close())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await user.click(within(panel()).getByRole('button', { name: 'Close Inbox' }))
    expect(hidden()).toBe(true)
  })

  it('also asks when the Agent is left while the page with the changes is hidden, and not when another of its pages opens', async () => {
    const { user, router, chatPath } = setup('config')
    await user.type(await screen.findByLabelText('Display name'), ' two')
    await openInPanel(user, 'Folder')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await user.keyboard(toggle)
    expect(hidden()).toBe(true)
    await user.click(within(sidebar()).getByRole('link', { name: defaultProject.name }))
    const dialog = await screen.findByRole('alertdialog')
    expect(router.state.location.pathname).toBe(chatPath)
    await user.click(within(dialog).getByRole('button', { name: 'Leave' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${defaultProject.name}`))
  })

  it('each Agent has its own panel, as it was when one comes back', async () => {
    const [a, b] = [makeAgent({ name: 'Agent A' }), makeAgent({ name: 'Agent B' })]
    const { user, router } = setup('config', { agents: [a, b] })
    await openInPanel(user, 'Folder')
    await act(() => router.navigate(defaultAgentPath(b.id, 'chat')))
    await screen.findByRole('heading', { level: 1, name: 'Agent B' })
    expect(hidden()).toBe(true)
    await act(() => router.navigate(defaultAgentPath(a.id, 'chat')))
    await screen.findByRole('heading', { level: 1, name: 'Agent A' })
    expect(tabNames()).toEqual(['Config', 'Folder'])
    expect(await findPanelTab('Folder')).toHaveAttribute('aria-selected', 'true')
  })

  it('a link to one message opens the Inbox at it, also when the Inbox is open already', async () => {
    const sender = agentParty(makeAgent({ name: 'dev' }))
    const agent = makeAgent({ name: 'Agent A' })
    const inbox = ['First', 'Second'].map((text) => makeInboxMessage({ from: sender, to: agentParty(agent), text }))
    inbox.push(makeInboxMessage({ from: consoleParty, to: agentParty(agent), text: 'Third' }))
    const { user, router } = setup('chat', { agents: [agent], inbox })
    await composer()
    const row = (message: Schemas['InboxMessage']) => within(panel()).getAllByText(message.text)[0].closest('li')!.querySelector('button')!
    const follow = async (message: Schemas['InboxMessage']) => {
      await act(() => router.navigate(`${defaultAgentPath(agent.id, 'inbox')}?message=${message.id}`))
      await waitFor(() => expect(row(message)).toHaveAttribute('aria-expanded', 'true'))
    }
    for (const message of inbox) await follow(message)
    expect(tabNames()).toEqual(['Inbox'])

    // The same link again, after the person folded the message and filtered it away.
    await user.click(row(inbox[2]))
    await user.click(within(panel()).getByRole('radio', { name: /^Unread/ }))
    await follow(inbox[2])
    expect(within(panel()).getByRole('radio', { name: /^All/ })).toBeChecked()
  })

  it('a link to a place in the folder goes there, also when the folder is open; a file that is not saved is asked about first', async () => {
    const entry = (path: string, type: 'dir' | 'file') => ({ name: path.split('/').at(-1)!, path, type, size: type === 'file' ? 5 : null, modifiedAt: '2026-10-12T08:00:00Z', symlinkTarget: null })
    const { user, router, agent } = setup()
    server.use(
      http.get(apiUrl('/agents/:agentId/folder/entries'), ({ request }) => {
        const path = new URL(request.url).searchParams.get('path') ?? ''
        const entries = path === '' ? [entry('docs', 'dir'), entry('notes', 'dir'), entry('todo.md', 'file')] : [entry(`${path}/in-${path}.md`, 'file')]
        return HttpResponse.json({ path, entries, nextCursor: null })
      }),
      http.get(apiUrl('/agents/:agentId/folder/content'), () => HttpResponse.text('Words')),
    )
    await composer()
    const follow = (path: string) => act(() => router.navigate(`${defaultAgentPath(agent.id, 'folder')}?path=${path}`))
    const files = () => within(panel()).findByRole('region', { name: 'Files' })
    await follow('docs')
    expect(await within(await files()).findByText('in-docs.md')).toBeInTheDocument()
    await follow('notes')
    expect(await within(await files()).findByText('in-notes.md')).toBeInTheDocument()

    // The same link again, after the person went elsewhere.
    await user.click(within(panel()).getByRole('treeitem', { name: /todo\.md/ }))
    await user.click(await within(panel()).findByRole('button', { name: 'Edit' }))
    expect(within(await files()).queryByText('in-notes.md')).toBeNull()
    await follow('notes')
    expect(await within(await files()).findByText('in-notes.md')).toBeInTheDocument()

    await user.click(within(panel()).getByRole('treeitem', { name: /todo\.md/ }))
    await user.click(await within(panel()).findByRole('button', { name: 'Edit' }))
    const editor = await within(await files()).findByRole('textbox')
    await user.type(editor, ' more')
    const answer = async (name: string) => user.click(within(await screen.findByRole('alertdialog', { name: 'Discard unsaved changes?' })).getByRole('button', { name }))
    await follow('docs')
    await answer('Cancel')
    expect(editor).toBeInTheDocument()
    expect((editor as HTMLTextAreaElement).value).toContain(' more')

    await user.click(within(panel()).getByRole('button', { name: 'Close Folder' }))
    const closing = await screen.findByRole('alertdialog')
    expect(closing).toHaveTextContent('You have unsaved changes')
    await user.click(within(closing).getByRole('button', { name: 'Cancel' }))
    expect(editor).toBeInTheDocument()

    await follow('docs')
    await answer('Discard changes')
    expect(await within(await files()).findByText('in-docs.md')).toBeInTheDocument()
    expect(editor).not.toBeInTheDocument()
    await user.click(within(panel()).getByRole('button', { name: 'Close Folder' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(hidden()).toBe(true)
  })

  it('on a phone each address is a page of its own', async () => {
    actAsPhone()
    const { router, agent } = setup('inbox')
    expect(await screen.findByText('No Inbox messages yet.')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(defaultAgentPath(agent.id, 'inbox'))
    expect(hidden()).toBe(true)
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  })
})
