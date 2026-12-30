import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import type { Schemas } from '@/api/client'
import { keys } from '@/api/queries'
import { apiUrl, defaultAgentPath, defaultProject, errorBody, makeAgent } from '@/test/api'
import { agentParty, consoleParty, makeInboxMessage, summaryOf } from '@/test/inbox'
import { projectBackend } from '@/test/projects'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { actAsComputer, actAsPhone, baseHandlers, findPanelTab, openInPanel, openPhoneDrawer, panel, resizableWindow, setWindowWidth, sidebar } from '@/test/shell'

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

  it('beside the conversation the marks at the edge of a page are short, so that they stay inside its margin', async () => {
    setup('config')
    await screen.findByRole('region', { name: 'Basics' })
    expect(document.querySelector('[data-panel-pages]')).toHaveClass('@container/panel')
    const marks = [...panel().querySelectorAll('[data-ruler-tick]')]
    expect(marks.length).toBeGreaterThan(1)
    for (const mark of marks) expect(mark.className).toMatch(/@max-\[1100px\]\/panel:w-(2|2\.5)(\s|$)/)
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

  it('with nothing opened there is no button at the top right and the shortcut does nothing; a page is never there twice, and with the last one the button goes', async () => {
    const { user } = setup()
    await composer()
    const show = () => screen.queryByRole('button', { name: 'Open side panel' })
    expect(show()).toBeNull()
    await user.keyboard(toggle)
    expect(hidden()).toBe(true)
    expect(document.querySelector('[data-file-panel]')).toBeNull()

    await openInPanel(user, 'Config')
    await openInPanel(user, 'Folder')
    await openInPanel(user, 'Config')
    expect(tabNames()).toEqual(['Config', 'Folder'])
    expect(await findPanelTab('Config')).toHaveAttribute('aria-selected', 'true')
    expect(within(panel()).queryByRole('button', { name: /new tab/i })).toBeNull()
    await user.keyboard(toggle)
    await user.click(show()!)
    expect(tabNames()).toEqual(['Config', 'Folder'])
    for (const name of ['Config', 'Folder']) await user.click(within(panel()).getByRole('button', { name: `Close ${name}` }))
    expect(hidden()).toBe(true)
    expect(show()).toBeNull()
    // The focus is back where the page was opened.
    expect(screen.getByRole('button', { name: 'More' })).toHaveFocus()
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

  it('the panel can lie over the conversation, which then cannot be reached; someone who comes to write or for one reply finds it free', async () => {
    setWindowWidth(1600)
    const { user, router, chatPath } = setup('config')
    const input = await composer()
    await findPanelTab('Config')
    const covered = () => input.closest('[inert]') !== null
    expect(covered()).toBe(false)
    const expand = () => user.click(within(panel()).getByRole('button', { name: 'Fill area' }))
    await expand()
    expect(covered()).toBe(true)
    await act(() => router.navigate(chatPath, { state: { focusMessage: true } }))
    expect(hidden()).toBe(true)
    expect(covered()).toBe(false)
    expect(input).toHaveFocus()

    await user.keyboard(toggle)
    expect(covered()).toBe(true)
    await act(() => router.navigate(`${chatPath}#run-00000000-0000-7000-8000-00000000aa01`))
    expect(hidden()).toBe(true)
    expect(tabNames).toThrow()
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

describe('What is open beside the conversation is not lost', () => {
  const entry = { name: 'todo.md', path: 'todo.md', type: 'file', size: 5, modifiedAt: '2026-10-12T08:00:00Z', symlinkTarget: null }
  const withFile = () =>
    server.use(
      http.get(apiUrl('/agents/:agentId/folder/entries'), () => HttpResponse.json({ path: '', entries: [entry], nextCursor: null })),
      http.get(apiUrl('/agents/:agentId/folder/content'), () => HttpResponse.text('Words')),
    )
  const editFile = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await within(panel()).findByRole('treeitem', { name: /todo\.md/ }))
    await user.click(await within(panel()).findByRole('button', { name: 'Edit' }))
    const editor = await within(await within(panel()).findByRole('region', { name: 'Files' })).findByRole('textbox')
    await user.type(editor, ' more')
    return editor as HTMLTextAreaElement
  }
  const row = (name: string) => within(sidebar()).getByRole('link', { name: new RegExp(`^${name}`) })

  it("a click on the Agent's own row changes nothing: not the conversation, not a form or a file that is not saved", async () => {
    const { user, router, chatPath } = setup('config')
    withFile()
    const name = await screen.findByLabelText('Display name')
    await user.type(name, ' two')
    await openInPanel(user, 'Folder')
    const editor = await editFile(user)
    const input = await composer()
    await user.click(row('Agent A'))
    await waitFor(() => expect(router.state.location.pathname).toBe(chatPath))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(input).toBeInTheDocument()
    expect(name).toBeInTheDocument()
    expect(name).toHaveValue('Agent A two')
    expect(editor).toBeInTheDocument()
    expect(editor.value).toContain(' more')
  })

  it('a file that is not saved is asked about before the Agent is left', async () => {
    const [a, b] = [makeAgent({ name: 'Agent A' }), makeAgent({ name: 'Agent B' })]
    const { user, router, chatPath } = setup('folder', { agents: [a, b] })
    withFile()
    await findPanelTab('Folder')
    const editor = await editFile(user)
    await user.click(row('Agent B'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('You have unsaved changes')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(router.state.location.pathname).toBe(chatPath)
    expect(editor.value).toContain(' more')
    await user.click(row('Agent B'))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Leave' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Agent B' })).toBeInTheDocument()
  })

  it('the project gets another name meanwhile: the tabs and the form stay', async () => {
    const agent = makeAgent({ name: 'Agent A' })
    const { state, handlers } = projectBackend({ projects: [{ ...defaultProject }], agents: [agent] })
    server.use(...handlers)
    const user = userEvent.setup()
    const { router, client } = renderRoutes(routes, defaultAgentPath(agent.id, 'config'))
    const name = await screen.findByLabelText('Display name')
    await user.type(name, ' two')
    state.projects[0].name = 'Another name'
    await act(() => client.invalidateQueries({ queryKey: ['projects'] }))
    await waitFor(() => expect(row('Agent A')).toHaveAttribute('aria-current', 'page'))
    expect(router.state.location.pathname).toBe(`/p/Another%20name/agents/${agent.id}/chat`)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(tabNames()).toEqual(['Config'])
    expect(name).toBeInTheDocument()
    expect(name).toHaveValue('Agent A two')
  })

  it('a window made as narrow as a phone and wide again shows the same conversation and the same form', async () => {
    const resize = resizableWindow(1280)
    const { user, router, agent, chatPath } = setup('config')
    const name = await screen.findByLabelText('Display name')
    await user.type(name, ' two')
    const conversation = await screen.findByRole('log')
    await resize(600)
    expect(hidden()).toBe(true)
    expect(conversation).toBeInTheDocument()
    // The page of its own there is the same form.
    await act(() => router.navigate(defaultAgentPath(agent.id, 'config')))
    expect(await screen.findByLabelText('Display name')).toBe(name)
    expect(name).toHaveValue('Agent A two')
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
    await resize(1280)
    await waitFor(() => expect(router.state.location.pathname).toBe(chatPath))
    expect(tabNames()).toEqual(['Config'])
    expect(panel()).toContainElement(name)
    expect(name).toHaveValue('Agent A two')
    expect(await composer()).toBeInTheDocument()
  })

  it('an Agent that is gone leaves no empty tabs behind', async () => {
    const agent = makeAgent({ name: 'Agent A' })
    let gone = false
    server.use(...baseHandlers([agent]))
    server.use(http.get(apiUrl(`/agents/${agent.id}`), () => (gone ? HttpResponse.json(errorBody('not_found'), { status: 404 }) : HttpResponse.json(agent))))
    const { client } = renderRoutes(routes, defaultAgentPath(agent.id, 'config'))
    await findPanelTab('Config')
    gone = true
    await act(() => client.invalidateQueries({ queryKey: keys.agent(agent.id) }))
    expect(await screen.findByText("This Agent doesn't exist or was deleted.")).toBeInTheDocument()
    expect(hidden()).toBe(true)
  })
})

describe('Going to one of its pages', () => {
  it('is no step of its own: Back leads to where the person was before the conversation', async () => {
    const { user, router, chatPath } = setup()
    await composer()
    await act(() => router.navigate(`/p/${defaultProject.name}`))
    await act(() => router.navigate(chatPath))
    await composer()
    for (const page of ['folder?path=docs', 'config#config-prompt', 'inbox']) {
      await act(() => router.navigate(chatPath.replace(/chat$/, page)))
      await waitFor(() => expect(router.state.location.pathname).toBe(chatPath))
    }
    expect(tabNames()).toEqual(['Folder', 'Config', 'Inbox'])
    await user.click(within(sidebar()).getByRole('link', { name: /^Agent A/ }))
    await waitFor(() => expect(router.state.location.pathname).toBe(chatPath))
    await act(() => router.navigate(-1))
    expect(router.state.location.pathname).toBe(`/p/${defaultProject.name}`)
  })

  it('works with a slash at the end of the address', async () => {
    const { router, agent, chatPath } = setup()
    await composer()
    await act(() => router.navigate(`${defaultAgentPath(agent.id, 'config')}/`))
    await findPanelTab('Config')
    expect(router.state.location.pathname).toBe(chatPath)
  })

  it('a link to a section of the settings puts the focus there, also when they are open', async () => {
    const { router, agent } = setup()
    await composer()
    const follow = async (section: string, title: string) => {
      await act(() => router.navigate(`${defaultAgentPath(agent.id, 'config')}#config-${section}`))
      await waitFor(() => expect(screen.getByRole('heading', { name: title })).toHaveFocus())
    }
    await follow('prompt', 'Prompt')
    await follow('clis', 'Available CLIs')
  })

  it('after the panel is hidden the focus is on the button that shows it, and stays in the message box for someone who writes', async () => {
    const { user } = setup()
    const input = await composer()
    const show = () => screen.getByRole('button', { name: 'Open side panel' })
    await openInPanel(user, 'Inbox')
    await user.keyboard(toggle)
    show().focus()
    await user.keyboard('{Enter}')
    expect(panel()).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(hidden()).toBe(true)
    expect(show()).toHaveFocus()

    await user.keyboard('{Enter}')
    await user.click(input)
    await user.keyboard(`Hello${toggle}`)
    expect(hidden()).toBe(true)
    expect(input).toHaveFocus()
  })
})

describe("The menu of an Agent's row", () => {
  const dots = (name: string) => within(sidebar()).findByRole('button', { name: `Actions for ${name}` })
  const items = async () => (await screen.findAllByRole('menuitem')).map((item) => item.textContent)
  const two = () => [makeAgent({ name: 'Agent A' }), makeAgent({ name: 'Agent B' })]

  it('offers its pages and its avatar on a computer, the terminal only where it may be used', async () => {
    actAsComputer()
    const first = setup()
    await first.user.click(await dots('Agent A'))
    expect(await items()).toEqual(['Folder', 'Config', 'Inbox', 'Change avatar'])
    first.unmount()
    const second = setup('chat', { terminal: true })
    await composer()
    await second.user.click(await dots('Agent A'))
    expect(await items()).toEqual(['Folder', 'Terminal', 'Config', 'Inbox', 'Change avatar'])
  })

  it.each(['Folder', 'Config', 'Inbox'])('%s opens beside the conversation of the Agent whose row it is, one step in the history', async (page) => {
    const [a, b] = two()
    const { user, router, chatPath } = setup('chat', { agents: [a, b] })
    await composer()
    await user.click(await dots('Agent B'))
    await user.click(await screen.findByRole('menuitem', { name: page }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Agent B' })).toBeInTheDocument()
    expect(await findPanelTab(page)).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => expect(router.state.location.pathname).toBe(defaultAgentPath(b.id, 'chat')))
    await act(() => router.navigate(-1))
    expect(router.state.location.pathname).toBe(chatPath)
    expect(hidden()).toBe(true)
  })

  it('by keyboard; the conversation of the shown Agent stays with what is written in it, and the focus comes back to the button', async () => {
    const { user, router, chatPath } = setup()
    const input = await composer()
    await user.type(input, 'Half a sent')
    const button = await dots('Agent A')
    act(() => button.focus())
    await user.keyboard('{Enter}')
    await screen.findByRole('menu')
    await user.keyboard('{Escape}')
    expect(button).toHaveFocus()
    await user.keyboard('{Enter}')
    await screen.findByRole('menu')
    await user.keyboard('{ArrowDown}{Enter}')
    expect(await findPanelTab('Config')).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => expect(router.state.location.pathname).toBe(chatPath))
    expect(input).toHaveValue('Half a sent')
    await user.click(within(panel()).getByRole('button', { name: 'Close Config' }))
    expect(hidden()).toBe(true)
    expect(button).toHaveFocus()
    expect(input).toHaveValue('Half a sent')
  })

  it("asks before unsaved settings are left for another Agent's page", async () => {
    const { user, router, chatPath } = setup('config', { agents: two() })
    await user.type(await screen.findByLabelText('Display name'), ' two')
    await user.click(await dots('Agent B'))
    await user.click(await screen.findByRole('menuitem', { name: 'Folder' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('You have unsaved changes')
    expect(router.state.location.pathname).toBe(chatPath)
    await user.click(within(dialog).getByRole('button', { name: 'Leave' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Agent B' })).toBeInTheDocument()
    await findPanelTab('Folder')
  })

  it('in the drawer of a phone each opens as a page of its own; Back leads to where the person was', async () => {
    actAsPhone()
    const [a, b] = two()
    const { user, router, chatPath } = setup('chat', { agents: [a, b], terminal: true })
    const drawer = await openPhoneDrawer(user)
    await user.click(await within(drawer).findByRole('button', { name: 'Actions for Agent B' }))
    expect(await items()).toEqual(['Folder', 'Terminal', 'Config', 'Inbox', 'Change avatar', 'Move up', 'Move down'])
    await user.click(screen.getByRole('menuitem', { name: 'Inbox' }))
    expect(await screen.findByText('No Inbox messages yet.')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(defaultAgentPath(b.id, 'inbox'))
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull()
    await act(() => router.navigate(-1))
    expect(router.state.location.pathname).toBe(chatPath)
  })
})

describe("The menu beside the Agent's name", () => {
  it('offers the same pages, by arrow keys too, with what it had below', async () => {
    const { user } = setup('chat', { terminal: true })
    await composer()
    await user.click(screen.getByRole('button', { name: 'More' }))
    const menu = await screen.findByRole('dialog', { name: 'Agent info' })
    await within(menu).findByRole('button', { name: 'Terminal' })
    const labels = [...menu.querySelectorAll('[data-menu-item]')].map((item) => item.textContent)
    expect(labels).toEqual(['Folder', 'Terminal', 'Config', 'Inbox', `Back to ${defaultProject.name}`])
    act(() => within(menu).getByRole('button', { name: 'Folder' }).focus())
    await user.keyboard('{ArrowUp}')
    expect(within(menu).getByRole('link')).toHaveFocus()
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}')
    expect(await findPanelTab('Config')).toHaveAttribute('aria-selected', 'true')
  })
})
