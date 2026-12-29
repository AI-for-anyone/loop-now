import type { ReactElement } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { apiUrl, errorBody, makeAgent, makeMessage, makeRun, makeStatus } from '@/test/api'
import { makeInboxMessage, consoleParty, externalParty, makeIdentity, agentParty, summaryOf } from '@/test/inbox'
import { renderWithQuery } from '@/test/render'
import { server } from '@/test/server'
import { panel } from '@/test/shell'
import { keys } from '@/api/queries'
import { InboxReminder, InboxReminderLine } from './InboxReminder'
import { renderChat } from '@/test/chat'
import { FoldToggleContext } from './long-message-fold'

const at = '2026-10-22T12:00:00Z'
const inRouter = (ui: ReactElement) => <MemoryRouter>{ui}</MemoryRouter>
const pluginParty: Schemas['InboxParticipant'] = { kind: 'plugin', id: null, address: 'plugin:lark-notify/lark', name: 'Lark notifications', deleted: false, pluginId: 'lark-notify', channelId: 'lark' }
const question = (labels: string[]): Schemas['InboxQuestion'] => ({ options: labels.map((label, i) => ({ id: String(i + 1), label })), expiresAt: '2099-01-01T18:00:00Z', state: 'open', answer: null })

// Serves one Inbox message to the Agent (and 404 for anything else), recording every request.
function serveOriginal(agentId: string, message: Schemas['InboxMessage']) {
  const requests: string[] = []
  server.use(http.all(apiUrl('/*'), ({ request }) => {
    const path = new URL(request.url).pathname
    requests.push(`${request.method} ${path}`)
    if (request.method === 'GET' && path.endsWith(`/agents/${agentId}/inbox/${message.id}`)) return HttpResponse.json(message)
    return HttpResponse.json(errorBody('not_found'), { status: 404 })
  }))
  return requests
}

it('is a centered platform stamp, not reply text: the Platform tag, one plain sentence and the time; the preview is only the tooltip', () => {
  const preview = `Start of the message\nsecond line <img src=x> ${'🟦'.repeat(120)}`
  const { container } = render(<InboxReminderLine at={at} agentName="leader" sender={consoleParty} preview={preview} />)
  const note = screen.getByRole('note', { name: 'Message from Console' })
  expect(note).toHaveAttribute('data-platform-stamp', 'message')
  expect(within(note).getByText('Platform')).toBeInTheDocument()
  expect(note).toHaveTextContent(/^PlatformMessage from Console\d/u)
  expect(note.querySelector('time')).toHaveAttribute('dateTime', at)
  expect(note).not.toHaveTextContent('Start of the message')
  expect(note.querySelector('[title]')).toHaveAttribute('title', 'Start of the message')
  expect(note.querySelectorAll('[data-stamp-rule]')).toHaveLength(2)
  expect(note.querySelector('svg')).toHaveClass('lucide-mail')
  expect(note.closest('article')).toBeNull()
  expect(container.querySelector('img')).toBeNull()
  // Without a message to open there is no action.
  expect(within(note).queryByRole('link')).toBeNull()
})

it('a message that woke a sleep early says so in the sentence, with an alarm clock; the sleep ID is only in the tooltip', () => {
  const sleepId = '00000000-0000-7000-8000-000000005003'
  render(<InboxReminderLine at={at} agentName="leader" sender={agentParty(makeAgent({ name: 'dev' }))} preview="128 KiB pushed" wakeSleepId={sleepId} />)
  const note = screen.getByRole('note', { name: 'Message from dev woke leader early' })
  expect(note).toHaveAttribute('data-platform-stamp', 'message-woke')
  expect(note).toHaveTextContent(/^PlatformMessage from dev woke leader early\d/u)
  expect(note).not.toHaveTextContent(/sleep|00000000/iu)
  expect(note.querySelector('svg')).toHaveClass('lucide-alarm-clock')
  expect(note.querySelector('[title]')).toHaveAttribute('title', `128 KiB pushed\nSleep ${sleepId}`)
})

it('a long name shortens by itself, so the rest of the sentence stays; the sentence still keeps to one line', () => {
  const name = 'a-very-long-agent-name-'.repeat(8)
  render(<InboxReminderLine at={at} agentName="leader" sender={agentParty(makeAgent({ name }))} wakeSleepId="00000000-0000-7000-8000-000000005006" />)
  const sentence = screen.getByRole('note').querySelector('[data-stamp-sentence]')!
  expect(sentence).toHaveClass('truncate', 'min-w-0')
  const [sender, agent] = sentence.querySelectorAll('[data-stamp-name]')
  expect(sender).toHaveTextContent(name)
  expect(sender).toHaveClass('truncate', 'max-w-[12em]')
  expect(agent).toHaveTextContent(/^leader$/u)
  expect(sentence).toHaveTextContent(`Message from ${name} woke leader early`)
})

it('reads the exact historical message once across rerenders, without unread lookup or writes; View message is a toggle button', async () => {
  const agent = makeAgent(), sender = externalParty(makeIdentity({ name: 'original-sender' }))
  const message = makeInboxMessage({ from: sender, to: agentParty(agent), text: 'Full original message', preview: 'Original summary' })
  const requests: string[] = []
  server.use(http.all(apiUrl('/*'), ({ request }) => {
    requests.push(`${request.method} ${new URL(request.url).pathname}`)
    if (request.method === 'GET' && new URL(request.url).pathname.endsWith(`/${message.id}`)) return HttpResponse.json(message)
    return HttpResponse.json(errorBody('not_found'), { status: 404 })
  }))
  const view = renderWithQuery(inRouter(<InboxReminder agentId={agent.id} agentName="leader" messageId={message.id} at={at} />))
  expect(screen.getByRole('note')).toHaveAccessibleName('New Inbox message')
  expect(await screen.findByRole('note', { name: 'Message from original-sender' })).toBeInTheDocument()
  expect(screen.getByRole('note').querySelector('[title]')).toHaveAttribute('title', 'Original summary')
  // View message unfolds the message in place: a button, not a link away from the chat.
  expect(screen.getByRole('button', { name: 'View message' })).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByRole('link')).toBeNull()
  view.rerender(inRouter(<InboxReminder agentId={agent.id} agentName="leader" messageId={message.id} at={at} />))
  expect(requests).toEqual([`GET /api/v1/agents/${agent.id}/inbox/${message.id}`])
})

it('has a neutral fallback without a trigger ID and makes no Inbox request', () => {
  renderWithQuery(<InboxReminder agentId="agent-without-trigger" agentName="leader" at={at} />)
  const note = screen.getByRole('note', { name: 'New Inbox message' })
  expect(note).not.toHaveTextContent('Message from')
  expect(within(note).queryByRole('link')).toBeNull()
})

it('without the original message, a woken sleep still reads plainly', () => {
  renderWithQuery(<InboxReminder agentId="agent-without-trigger" agentName="leader" at={at} wakeSleepId="00000000-0000-7000-8000-000000005004" />)
  expect(screen.getByRole('note', { name: 'A new message woke leader early' })).toBeInTheDocument()
})

it('keeps the fallback for a missing original, without guessing another sender or linking to it; opened, it says the message is gone', async () => {
  const agent = makeAgent()
  const user = userEvent.setup()
  server.use(http.get(apiUrl(`/agents/${agent.id}/inbox/missing`), () => HttpResponse.json(errorBody('not_found'), { status: 404 })))
  const view = renderWithQuery(inRouter(<InboxReminder agentId={agent.id} agentName="leader" messageId="missing" at={at} />))
  await waitFor(() => expect(view.client.getQueryState(keys.agentInboxMessage(agent.id, 'missing'))?.status).toBe('error'))
  expect(screen.getByRole('note')).toHaveAccessibleName('New Inbox message')
  await user.click(screen.getByRole('button', { name: 'View message' }))
  const region = screen.getByRole('region', { name: 'New Inbox message' })
  expect(region).toHaveTextContent(/^This message no longer exists\.$/u)
  expect(region.querySelector('.markdown')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()
})

it('View message unfolds the whole message right under the stamp, Hide folds it again, and nothing is written', async () => {
  const agent = makeAgent(), sender = externalParty(makeIdentity({ name: 'original-sender' }))
  const message = makeInboxMessage({
    from: sender,
    to: agentParty(agent),
    text: 'Release notes\n\n**Bold part** with `inline code`\n\n| a | b |\n| - | - |\n| 1 | 2 |',
    preview: 'Release notes',
    images: [{ id: '00000000-0000-7000-8000-000000000105', mimeType: 'image/png', size: 4, width: 1, height: 1 }],
    question: question(['Ship it', 'Wait']),
  })
  const requests = serveOriginal(agent.id, message)
  const user = userEvent.setup()
  renderWithQuery(inRouter(<InboxReminder agentId={agent.id} agentName="leader" messageId={message.id} at={at} />))
  const note = await screen.findByRole('note', { name: 'Message from original-sender' })
  const button = within(note).getByRole('button', { name: 'View message' })
  expect(screen.queryByRole('region')).toBeNull()

  await user.click(button)
  expect(button).toHaveAccessibleName('Hide')
  expect(button).toHaveAttribute('aria-expanded', 'true')
  expect(button).toHaveFocus()
  const card = screen.getByRole('region', { name: 'Message from original-sender' })
  expect(button).toHaveAttribute('aria-controls', card.id)
  // The card sits under the stamp, not inside its pill.
  expect(note.contains(card)).toBe(false)
  expect(note.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // Sender, sent time, the whole text as Markdown, images and the question's summary, as the Inbox tab shows them.
  expect(within(card).getByText('original-sender')).toBeInTheDocument()
  expect(within(card).getByText('@original-sender')).toBeInTheDocument()
  expect(card.querySelector('time')).toHaveAttribute('dateTime', message.createdAt)
  expect(within(card).getByText('Bold part').tagName).toBe('STRONG')
  expect(within(card).getByRole('table')).toBeInTheDocument()
  expect(within(card).getByRole('list', { name: 'Message images' }).querySelector('img')).toHaveAttribute('src', expect.stringContaining('/message-images/00000000-0000-7000-8000-000000000105'))
  expect(within(card).getByRole('region', { name: 'Original question' })).toHaveTextContent('Ship it')
  expect(within(card).getByRole('link', { name: 'Open in Inbox' })).toHaveAttribute('href', `/inbox?message=${message.id}`)

  await user.click(button)
  expect(button).toHaveAccessibleName('View message')
  expect(button).toHaveAttribute('aria-expanded', 'false')
  expect(button).toHaveFocus()
  expect(screen.queryByRole('region', { name: 'Message from original-sender' })).toBeNull()
  // The message was read once; opening it reads nothing more of the Inbox and changes no read state.
  expect(requests.filter((request) => request.includes('/inbox'))).toEqual([`GET /api/v1/agents/${agent.id}/inbox/${message.id}`])
  expect(requests.filter((request) => !request.startsWith('GET '))).toEqual([])
})

it('toggles from the keyboard: Tab reaches the button, Enter and Space open and close it, the focus stays on it', async () => {
  const agent = makeAgent()
  const message = makeInboxMessage({ from: consoleParty, to: agentParty(agent), text: 'Keyboard message' })
  serveOriginal(agent.id, message)
  const user = userEvent.setup()
  renderWithQuery(inRouter(<InboxReminder agentId={agent.id} agentName="leader" messageId={message.id} at={at} />))
  await screen.findByRole('note', { name: 'Message from Console' })
  await user.tab()
  const button = screen.getByRole('button', { name: 'View message' })
  expect(button).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(await screen.findByRole('region', { name: 'Message from Console' })).toHaveTextContent('Keyboard message')
  expect(button).toHaveFocus()
  await user.keyboard(' ')
  expect(screen.queryByRole('region')).toBeNull()
  expect(button).toHaveAccessibleName('View message')
  expect(button).toHaveFocus()
})

it('while the message loads, the opened stamp shows one line', async () => {
  const agent = makeAgent()
  server.use(http.get(apiUrl(`/agents/${agent.id}/inbox/:messageId`), async () => {
    await delay('infinite')
    return HttpResponse.json(errorBody('not_found'), { status: 404 })
  }))
  const user = userEvent.setup()
  renderWithQuery(inRouter(<InboxReminder agentId={agent.id} agentName="leader" messageId="00000000-0000-7000-a000-000000009001" at={at} />))
  await user.click(screen.getByRole('button', { name: 'View message' }))
  const region = screen.getByRole('region', { name: 'New Inbox message' })
  expect(region).toHaveTextContent(/^Loading…$/u)
  expect(within(region).queryByRole('link')).toBeNull()
})

it('a failed read shows the error inline with a retry, which loads the message in place', async () => {
  const agent = makeAgent()
  const message = makeInboxMessage({ from: consoleParty, to: agentParty(agent), text: 'Loaded on retry' })
  let gets = 0
  server.use(http.get(apiUrl(`/agents/${agent.id}/inbox/${message.id}`), () => {
    gets++
    return gets === 1 ? HttpResponse.json(errorBody('internal_error'), { status: 500 }) : HttpResponse.json(message)
  }))
  const user = userEvent.setup()
  const view = renderWithQuery(inRouter(<InboxReminder agentId={agent.id} agentName="leader" messageId={message.id} at={at} />))
  await waitFor(() => expect(view.client.getQueryState(keys.agentInboxMessage(agent.id, message.id))?.status).toBe('error'))
  await user.click(screen.getByRole('button', { name: 'View message' }))
  const region = screen.getByRole('region', { name: 'New Inbox message' })
  expect(within(region).getByRole('alert')).toBeInTheDocument()
  await user.click(within(region).getByRole('button', { name: 'Retry' }))
  const card = await screen.findByRole('region', { name: 'Message from Console' })
  expect(card).toHaveTextContent('Loaded on retry')
  expect(within(card).queryByRole('alert')).toBeNull()
  expect(gets).toBe(2)
})

it('a plugin sender keeps its chip in the card, and a deleted sender its mark', async () => {
  const agent = makeAgent()
  const fromPlugin = makeInboxMessage({ from: pluginParty, to: agentParty(agent), text: 'Someone @-mentioned you' })
  const fromDeleted = makeInboxMessage({ from: externalParty(makeIdentity({ name: 'gone-sender' }), true), to: agentParty(agent), text: 'Sent before the identity was deleted' })
  server.use(http.get(apiUrl(`/agents/${agent.id}/inbox/:messageId`), ({ params }) => HttpResponse.json([fromPlugin, fromDeleted].find((m) => m.id === params.messageId))))
  const user = userEvent.setup()
  renderWithQuery(inRouter(<>
    <InboxReminder agentId={agent.id} agentName="leader" messageId={fromPlugin.id} at={at} />
    <InboxReminder agentId={agent.id} agentName="leader" messageId={fromDeleted.id} at={at} />
  </>))
  await screen.findByRole('note', { name: 'Message from Plugin · Lark notifications' })
  await screen.findByRole('note', { name: 'Message from gone-sender (Deleted identity)' })
  for (const button of screen.getAllByRole('button', { name: 'View message' })) await user.click(button)
  const plugin = screen.getByRole('region', { name: 'Message from Plugin · Lark notifications' })
  expect(within(plugin).getByText('Plugin · Lark notifications').parentElement).toHaveAttribute('title', 'plugin:lark-notify/lark')
  const deleted = screen.getByRole('region', { name: 'Message from gone-sender (Deleted identity)' })
  expect(within(deleted).getByText('gone-sender')).toBeInTheDocument()
  expect(within(deleted).getByText('Deleted identity')).toBeInTheDocument()
})

it('stays open while the page lives: the same stamp mounted again shows its message the way it was left', async () => {
  const agent = makeAgent()
  const message = makeInboxMessage({ from: consoleParty, to: agentParty(agent), text: 'Still open' })
  serveOriginal(agent.id, message)
  const user = userEvent.setup()
  const stamp = <InboxReminder agentId={agent.id} agentName="leader" messageId={message.id} stampId="00000000-0000-7000-b000-000000000001" at={at} />
  const first = renderWithQuery(inRouter(stamp))
  await screen.findByRole('note', { name: 'Message from Console' })
  await user.click(screen.getByRole('button', { name: 'View message' }))
  first.unmount()
  renderWithQuery(inRouter(stamp))
  expect(screen.getByRole('button', { name: 'Hide' })).toHaveAttribute('aria-expanded', 'true')
  expect(await screen.findByRole('region', { name: 'Message from Console' })).toHaveTextContent('Still open')
})

it('tells the chat when it opens and closes, so the chat stops following the newest content and never scrolls by itself', async () => {
  const agent = makeAgent()
  const message = makeInboxMessage({ from: consoleParty, to: agentParty(agent), text: 'Opened near the bottom' })
  serveOriginal(agent.id, message)
  const onToggle = vi.fn()
  const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView')
  const user = userEvent.setup()
  renderWithQuery(inRouter(<FoldToggleContext value={onToggle}><InboxReminder agentId={agent.id} agentName="leader" messageId={message.id} at={at} /></FoldToggleContext>))
  await screen.findByRole('note', { name: 'Message from Console' })
  expect(onToggle).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'View message' }))
  expect(onToggle).toHaveBeenLastCalledWith(true)
  await user.click(screen.getByRole('button', { name: 'Hide' }))
  expect(onToggle).toHaveBeenLastCalledWith(false)
  expect(onToggle).toHaveBeenCalledTimes(2)
  expect(scrollIntoView).not.toHaveBeenCalled()
  scrollIntoView.mockRestore()
})

it('normal chat uses its run trigger and does not refetch the summary for streamed text', async () => {
  const agent = makeAgent({ name: 'leader' }), sender = agentParty(makeAgent({ name: 'Real sender Agent' }))
  const original = makeInboxMessage({ from: sender, to: agentParty(agent), text: 'Actual message', preview: 'Exact summary of the original message' })
  const run = makeRun({ triggerInboxMessageId: original.id, status: 'running', endedAt: null })
  let gets = 0, unreadGets = 0, posts = 0
  const { emit } = await renderChat({ agent, messages: [makeMessage({ origin: 'inbox_reminder', text: 'Instructions not to show: loopctl inbox list --unread', run: { ...run, triggerInboxMessageId: undefined } })], handlers: [
    http.get(apiUrl(`/agents/${agent.id}/inbox/${original.id}`), () => { gets++; return HttpResponse.json(original) }),
    http.get(apiUrl(`/agents/${agent.id}/inbox`), () => { unreadGets++; return HttpResponse.json({ messages: [], nextCursor: null }) }),
    http.post(apiUrl('/*'), () => { posts++; return new HttpResponse(null, { status: 500 }) }),
  ] })
  expect(screen.getByRole('note')).toHaveAccessibleName('New Inbox message')
  await emit('snapshot', { status: makeStatus(agent.id, { busy: true, currentRun: run }), currentText: '', queuedRuns: [], queueItems: [] })
  expect(await screen.findByRole('note', { name: 'Message from Real sender Agent' })).toBeInTheDocument()
  await emit('run.text', { runId: run.id, delta: 'Streamed part one' })
  await emit('run.text', { runId: run.id, delta: ' and part two' })
  expect(await screen.findByText('Streamed part one and part two')).toBeInTheDocument()
  expect(screen.getByRole('note')).not.toHaveTextContent(/loopctl|Exact summary/u)
  expect({ gets, unreadGets, posts }).toEqual({ gets: 1, unreadGets: 0, posts: 0 })
})

it('View message in the chat unfolds the message in place; Open in Inbox opens the Agent Inbox beside the chat with that message open', async () => {
  const agent = makeAgent({ name: 'leader' }), dev = makeAgent({ name: 'dev' })
  const original = makeInboxMessage({ from: agentParty(dev), to: agentParty(agent), text: 'The 128 KiB change is pushed', preview: 'The 128 KiB change is pushed' })
  const other = makeInboxMessage({ from: consoleParty, to: agentParty(agent), text: 'Another message' })
  const run = makeRun({ triggerInboxMessageId: original.id, wakeSleepId: '00000000-0000-7000-8000-000000005005' })
  const { user } = await renderChat({ agent, messages: [makeMessage({ origin: 'inbox_reminder', text: 'Platform reminder', run }), makeMessage({ role: 'assistant', text: 'On it', run })], handlers: [
    http.get(apiUrl(`/agents/${agent.id}/inbox/:messageId`), ({ params }) => HttpResponse.json([original, other].find((m) => m.id === params.messageId))),
    http.get(apiUrl(`/agents/${agent.id}/inbox`), () => HttpResponse.json({ messages: [other, original].map(summaryOf), nextCursor: null })),
  ] })
  await screen.findByRole('note', { name: 'Message from dev woke leader early' })
  await user.click(screen.getByRole('button', { name: 'View message' }))
  const card = screen.getByRole('region', { name: 'Message from dev woke leader early' })
  expect(await within(card).findByText('The 128 KiB change is pushed', { selector: 'p' })).toBeInTheDocument()
  // Still in the chat: the conversation and the reply below the stamp are where they were.
  expect(screen.getByRole('log')).toContainElement(card)
  expect(screen.getByText('On it')).toBeInTheDocument()
  await user.click(within(card).getByRole('link', { name: 'Open in Inbox' }))
  const received = await within(panel()).findByRole('list', { name: 'Messages received by leader' })
  const list = within(received)
  const row = list.getByRole('button', { name: /dev/ })
  expect(row).toHaveAttribute('aria-expanded', 'true')
  expect(await list.findByText('The 128 KiB change is pushed', { selector: 'p' })).toBeInTheDocument()
  expect(card).toBeInTheDocument() // the chat stays as it was
  expect(list.getByRole('button', { name: /Console/ })).toHaveAttribute('aria-expanded', 'false')
})

it('keeps the deleted sender label and its original parentheses', () => {
  render(<InboxReminderLine at={at} agentName="leader" sender={externalParty(makeIdentity({ name: 'original-sender' }), true)} preview="Original summary" />)
  expect(screen.getByRole('note')).toHaveAccessibleName('Message from original-sender (Deleted identity)')
})
