import type { ReactElement } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router'
import { expect, it } from 'vitest'
import { apiUrl, errorBody, makeAgent, makeMessage, makeRun, makeStatus } from '@/test/api'
import { makeInboxMessage, consoleParty, externalParty, makeIdentity, agentParty, summaryOf } from '@/test/inbox'
import { renderWithQuery } from '@/test/render'
import { server } from '@/test/server'
import { keys } from '@/api/queries'
import { InboxReminder, InboxReminderLine } from './InboxReminder'
import { renderChat } from '@/test/chat'

const at = '2026-10-22T12:00:00Z'
const inRouter = (ui: ReactElement) => <MemoryRouter>{ui}</MemoryRouter>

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

it('reads the exact historical message once across rerenders, without unread lookup or writes; View message opens it in the Inbox tab', async () => {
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
  expect(screen.getByRole('link', { name: 'View message' })).toHaveAttribute('href', `/inbox?message=${message.id}`)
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

it('keeps the fallback for a missing original, without guessing another sender or linking to it', async () => {
  const agent = makeAgent()
  server.use(http.get(apiUrl(`/agents/${agent.id}/inbox/missing`), () => HttpResponse.json(errorBody('not_found'), { status: 404 })))
  const view = renderWithQuery(inRouter(<InboxReminder agentId={agent.id} agentName="leader" messageId="missing" at={at} />))
  await waitFor(() => expect(view.client.getQueryState(keys.agentInboxMessage(agent.id, 'missing'))?.status).toBe('error'))
  expect(screen.getByRole('note')).toHaveAccessibleName('New Inbox message')
  expect(screen.queryByRole('link')).toBeNull()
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

it('View message in the chat opens the Agent Inbox tab with that message open', async () => {
  const agent = makeAgent({ name: 'leader' }), dev = makeAgent({ name: 'dev' })
  const original = makeInboxMessage({ from: agentParty(dev), to: agentParty(agent), text: 'The 128 KiB change is pushed', preview: 'The 128 KiB change is pushed' })
  const other = makeInboxMessage({ from: consoleParty, to: agentParty(agent), text: 'Another message' })
  const run = makeRun({ triggerInboxMessageId: original.id, wakeSleepId: '00000000-0000-7000-8000-000000005005' })
  const { user } = await renderChat({ agent, messages: [makeMessage({ origin: 'inbox_reminder', text: 'Platform reminder', run }), makeMessage({ role: 'assistant', text: 'On it', run })], handlers: [
    http.get(apiUrl(`/agents/${agent.id}/inbox/:messageId`), ({ params }) => HttpResponse.json([original, other].find((m) => m.id === params.messageId))),
    http.get(apiUrl(`/agents/${agent.id}/inbox`), () => HttpResponse.json({ messages: [other, original].map(summaryOf), nextCursor: null })),
  ] })
  await screen.findByRole('note', { name: 'Message from dev woke leader early' })
  await user.click(screen.getByRole('link', { name: 'View message' }))
  const list = within(await screen.findByRole('list', { name: 'Messages received by leader' }))
  const row = list.getByRole('button', { name: /dev/ })
  expect(row).toHaveAttribute('aria-expanded', 'true')
  expect(await screen.findByText('The 128 KiB change is pushed', { selector: 'p' })).toBeInTheDocument()
  expect(list.getByRole('button', { name: /Console/ })).toHaveAttribute('aria-expanded', 'false')
})

it('keeps the deleted sender label and its original parentheses', () => {
  render(<InboxReminderLine at={at} agentName="leader" sender={externalParty(makeIdentity({ name: 'original-sender' }), true)} preview="Original summary" />)
  expect(screen.getByRole('note')).toHaveAccessibleName('Message from original-sender (Deleted identity)')
})
