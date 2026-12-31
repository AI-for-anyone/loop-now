import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import { SIDEBAR_COLLAPSED_KEY } from '@/app/AppLayout'
import { SIDEBAR_EXPANDED_PROJECTS_KEY } from '@/app/sidebar-tree-state'
import type { Schemas } from '@/api/client'
import { apiUrl, errorBody, defaultProject, makeAgent, makeMessage, makeRun } from '@/test/api'
import { renderChat } from '@/test/chat'
import { agentParty, consoleParty, externalParty, fakeInbox, makeIdentity, makeInboxMessage, pendingOf, summaryOf } from '@/test/inbox'
import { FakeIntersectionObserver } from '@/test/intersection-observer'
import { makeAgentOverview, renderOverview } from '@/test/overview'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { actAsPhone, baseHandlers, openPhoneDrawer } from '@/test/shell'
import { makeTaskDetail, taskId, nodeId } from '@/test/tasks'
import { InboxRedirect } from './InboxRedirect'

type Message = Schemas['InboxMessage']
const open = (options: string[]): Message['question'] => ({ options: options.map((label, i) => ({ id: String(i + 1), label })), expiresAt: '2099-01-01T18:00:00Z', state: 'open', answer: null })

function chatSetup() {
  const agent = makeAgent({ name: 'dev-helper' })
  const run = makeRun({ queuedAt: '2026-10-12T08:00:00Z', startedAt: '2026-10-12T08:00:00Z', endedAt: '2026-10-12T08:00:30Z' })
  const turn = [makeMessage({ text: 'Change the write order first', run, createdAt: '2026-10-12T08:00:00Z' }), makeMessage({ role: 'assistant', text: 'Done, it is changed', run, createdAt: '2026-10-12T08:00:01Z' })]
  const note = makeInboxMessage({ from: agentParty(agent), to: consoleParty, text: 'server-main is merged, please confirm the expected values', whenBusy: null })
  const question = makeInboxMessage({ from: agentParty(agent), to: consoleParty, text: 'Should the expected values follow the new v3 table or the old one?', whenBusy: null, question: open(['Use the new v3 table', 'Keep the old table']) })
  const mine = makeInboxMessage({ from: consoleParty, to: agentParty(agent), text: 'Messages you send it are not repeated here' })
  const inbox = fakeInbox({ messages: [note, question, mine] })
  return { agent, turn, note, question, inbox }
}

const consoleItem = (message: Message) => {
  const el = document.querySelector<HTMLElement>(`[data-console-message-id="${message.id}"]`)
  if (!el) throw new Error('message not rendered yet')
  return el
}

// The question on top of the message box.
const dock = () => {
  const el = document.querySelector<HTMLElement>('[data-box-ask] [data-question-dock]')
  if (!el) throw new Error('no question on the message box')
  return el
}
const box = () => screen.getByRole('textbox', { name: 'Message' })

describe('Messages for you in the Agent chat', () => {
  it('sorted into the chat by time, the name row has “For you” and an unread dot; messages you sent it are not repeated; the top bar has no inbox', async () => {
    const { agent, turn, note, question, inbox } = chatSetup()
    await renderChat({ agent, messages: turn, handlers: inbox.handlers })
    const item = await waitFor(() => consoleItem(note))
    expect(within(item).getByText('For you')).toBeVisible()
    expect(within(item).getByText('Unread')).toBeInTheDocument()
    expect(within(item).getByText('server-main is merged, please confirm the expected values')).toBeVisible()
    expect(consoleItem(question)).toBeTruthy()
    expect(screen.queryByText('Messages you send it are not repeated here')).toBeNull()
    // Placed after the turn that started earlier.
    const log = screen.getByRole('log')
    const order = [...log.querySelectorAll('[data-run-id], [data-console-message-id]')].map((el) => el.getAttribute('data-console-message-id') ?? 'turn')
    expect(order).toEqual(['turn', note.id, question.id])
    expect(within(screen.getByRole('navigation', { name: 'Main navigation' })).queryByRole('link', { name: /Inbox/ })).toBeNull()
  })

  it('marked read when scrolled into view, only once, and the dot goes away', async () => {
    const { agent, turn, note, inbox } = chatSetup()
    await renderChat({ agent, messages: turn, handlers: inbox.handlers })
    const item = await waitFor(() => consoleItem(note))
    act(() => FakeIntersectionObserver.trigger(item, true))
    act(() => FakeIntersectionObserver.trigger(item, true))
    await waitFor(() => expect(within(consoleItem(note)).queryByText('Unread')).toBeNull())
    expect(inbox.readMessages).toEqual([note.id])
  })

  it('the open question is one block with the message box, and the chat only points down to it; an option answers the original question, and what was chosen then stays in the chat', async () => {
    const { agent, turn, question, inbox } = chatSetup()
    const { user } = await renderChat({ agent, messages: turn, handlers: inbox.handlers })
    await waitFor(() => expect(dock()).toHaveAttribute('data-question-dock', question.id))
    expect(dock().closest('[data-chat-input]')).toContainElement(box())
    expect(within(dock()).getByRole('heading', { name: question.text })).toBeVisible()
    expect(within(consoleItem(question)).getByText('Waiting for your answer below')).toBeVisible()
    expect(within(consoleItem(question)).queryByRole('button', { name: 'Keep the old table' })).toBeNull()
    await user.click(within(dock()).getByRole('button', { name: 'Keep the old table' }))
    await waitFor(() => expect(inbox.sent).toEqual([{ optionId: '2', whenBusy: 'queue', replyTo: question.id }]))
    await waitFor(() => expect(within(consoleItem(question)).getByRole('button', { name: 'Keep the old table' })).toHaveAttribute('aria-pressed', 'true'))
    expect(within(consoleItem(question)).getByRole('button', { name: 'Use the new v3 table' })).toBeDisabled()
    expect(within(consoleItem(question)).getByText(/You chose "Keep the old table" at .+/)).toBeVisible()
    expect(document.querySelector('[data-box-ask]')).toBeNull()
  })

  it('a late option (the question is already closed) is submitted only once, the block goes, and it does not turn into a plain message', async () => {
    const { agent, turn, question, inbox } = chatSetup()
    let calls = 0
    const closed = http.post(apiUrl(`/inbox/messages/${question.id}/reply`), () => {
      calls++
      inbox.messages.find((m) => m.id === question.id)!.question!.state = 'closed'
      return HttpResponse.json({ error: { code: 'question_closed', message: 'The question is closed', details: { question: { ...question.question!, state: 'closed' } } } }, { status: 409 })
    })
    const { user } = await renderChat({ agent, messages: turn, handlers: [closed, ...inbox.handlers] })
    await user.click(await waitFor(() => within(dock()).getByRole('button', { name: 'Use the new v3 table' })))
    expect(await within(consoleItem(question)).findByText('Closed')).toBeVisible()
    expect(within(consoleItem(question)).getByRole('button', { name: 'Keep the old table' })).toBeDisabled()
    expect(within(consoleItem(question)).queryByRole('button', { name: 'Reply to this question' })).toBeNull()
    expect(document.querySelector('[data-box-ask]')).toBeNull()
    expect(calls).toBe(1); expect(inbox.sent).toEqual([])
  })

  it('text sent from the box answers the question, not as a plain chat message', async () => {
    const { agent, turn, question, inbox } = chatSetup()
    const posts: Schemas['SendMessageInput'][] = []
    const { user } = await renderChat({ agent, messages: turn, handlers: [...inbox.handlers, http.post(apiUrl(`/agents/${agent.id}/messages`), async ({ request }) => { posts.push((await request.json()) as Schemas['SendMessageInput']); return HttpResponse.json({}, { status: 500 }) })] })
    await waitFor(() => expect(box()).toHaveAttribute('placeholder', 'Or write your own answer'))
    await user.type(box(), 'Use the old table, leave pricing alone for now{Enter}')
    await waitFor(() => expect(inbox.sent).toEqual([{ text: 'Use the old table, leave pricing alone for now', whenBusy: 'queue', replyTo: question.id }]))
    await waitFor(() => expect(box()).toHaveValue(''))
    expect(posts).toEqual([])
  })

  it('a “/” command written while a question waits is not taken as the answer', async () => {
    const { agent, turn, inbox } = chatSetup()
    const posts: Schemas['SendMessageInput'][] = []
    const { user } = await renderChat({ agent, messages: turn, handlers: [...inbox.handlers, http.post(apiUrl(`/agents/${agent.id}/messages`), async ({ request }) => { posts.push((await request.json()) as Schemas['SendMessageInput']); return HttpResponse.json({}, { status: 500 }) })] })
    await waitFor(() => expect(box()).toHaveAttribute('placeholder', 'Or write your own answer'))
    await user.type(box(), '/review now{Enter}')
    await waitFor(() => expect(posts).toEqual([expect.objectContaining({ text: '/review now' })]))
    expect(inbox.sent).toEqual([])
  })

  it('an answer that does not go through says so on the block and keeps the text', async () => {
    const { agent, turn, question, inbox } = chatSetup()
    const failing = http.post(apiUrl(`/inbox/messages/${question.id}/reply`), () => HttpResponse.json(errorBody('internal_error', 'The database is locked'), { status: 500 }))
    const { user } = await renderChat({ agent, messages: turn, handlers: [failing, ...inbox.handlers] })
    await waitFor(() => expect(dock()).toBeTruthy())
    await user.type(box(), 'Use the old table{Enter}')
    expect(await within(dock()).findByRole('alert')).toBeInTheDocument()
    expect(box()).toHaveValue('Use the old table')
  })

  it('with two questions open, the newest waits on the box; the older one keeps its buttons and “Reply to this question” in the chat', async () => {
    const { agent, turn, question, note } = chatSetup()
    const newer = makeInboxMessage({ from: agentParty(agent), to: consoleParty, text: 'Release today?', whenBusy: null, question: open(['Yes', 'Tomorrow']) })
    const inbox = fakeInbox({ messages: [note, question, newer] })
    const { user } = await renderChat({ agent, messages: turn, handlers: inbox.handlers })
    await waitFor(() => expect(dock()).toHaveAttribute('data-question-dock', newer.id))
    expect(within(consoleItem(question)).getByRole('button', { name: 'Keep the old table' })).toBeEnabled()
    await user.click(within(consoleItem(question)).getByRole('button', { name: 'Reply to this question' }))
    expect(screen.getByText('Replying to dev-helper\'s question')).toBeVisible()
    expect(box()).toHaveFocus()
    expect(box()).toHaveAttribute('placeholder', 'Type your answer to this question…')
    await user.click(screen.getByRole('button', { name: 'Cancel replying to this question' }))
    expect(screen.queryByText('Replying to dev-helper\'s question')).toBeNull()
    await user.click(within(consoleItem(question)).getByRole('button', { name: 'Reply to this question' }))
    await user.type(box(), 'The old one{Enter}')
    await waitFor(() => expect(inbox.sent).toEqual([{ text: 'The old one', whenBusy: 'queue', replyTo: question.id }]))
    await waitFor(() => expect(screen.queryByText('Replying to dev-helper\'s question')).toBeNull())
  })

  it('on a phone the question stays in the chat with its buttons', async () => {
    actAsPhone()
    const { agent, turn, question, inbox } = chatSetup()
    const { user } = await renderChat({ agent, messages: turn, handlers: inbox.handlers })
    const item = await waitFor(() => consoleItem(question))
    expect(within(item).getByText(/Question · Open until .+/)).toBeVisible()
    expect(document.querySelector('[data-box-ask]')).toBeNull()
    await user.click(within(item).getByRole('button', { name: 'Keep the old table' }))
    await waitFor(() => expect(inbox.sent).toEqual([{ optionId: '2', whenBusy: 'queue', replyTo: question.id }]))
  })

  it('when the text is not recorded as an answer (the response answerTo is not the question), says it was saved as an ordinary note', async () => {
    const { agent, turn, question, inbox } = chatSetup()
    const ordinary = http.post(apiUrl(`/inbox/messages/${question.id}/reply`), async ({ request }) => {
      const body = (await request.json()) as Schemas['InboxReplyInput']
      return HttpResponse.json(makeInboxMessage({ from: consoleParty, to: question.from, threadId: question.threadId, inReplyTo: question.id, text: body.text!, answerTo: null }), { status: 201 })
    })
    const { user } = await renderChat({ agent, messages: turn, handlers: [ordinary, ...inbox.handlers] })
    await waitFor(() => expect(dock()).toBeTruthy())
    await user.type(box(), 'Late text{Enter}')
    expect(await screen.findByText('Saved as an ordinary note, not recorded as an answer.')).toBeVisible()
  })
})

describe('Old inbox addresses', () => {
  const renderRedirect = (path: string) => renderRoutes([{ path: '/inbox/:threadId?', element: <InboxRedirect /> }, { path: '*', element: <p>Arrived</p> }], path)

  it('an Agent thread goes to its chat and an external identity thread to its page; an unreadable or missing thread goes back to the overview', async () => {
    const agent = makeAgent(), identity = makeIdentity({ name: 'ci-bot' })
    const withAgent = makeInboxMessage({ from: agentParty(agent), to: consoleParty })
    const withIdentity = makeInboxMessage({ from: externalParty(identity), to: consoleParty })
    server.use(...fakeInbox({ messages: [withAgent, withIdentity] }).handlers)
    let view = renderRedirect(`/inbox/${withAgent.threadId}`)
    await waitFor(() => expect(view.router.state.location.pathname).toBe(`/agents/${agent.id}/chat`))
    view.unmount()
    view = renderRedirect(`/inbox/${withIdentity.threadId}`)
    await waitFor(() => expect(view.router.state.location.pathname).toBe(`/identities/${identity.id}`))
    view.unmount()
    view = renderRedirect('/inbox/00000000-0000-7000-a000-999999999999')
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/'))
    view.unmount()
    view = renderRedirect('/inbox')
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/'))
  })

  it('a task instance thread goes to the task node the message belongs to', async () => {
    const detail = makeTaskDetail(defaultProject.id)
    const agent = makeAgent()
    const message = makeInboxMessage({ from: agentParty(agent), to: consoleParty, task: { taskId, nodeRunId: nodeId, runtimeId: detail.nodes[1].runtimeId } })
    server.use(...fakeInbox({ messages: [message] }).handlers, http.get(apiUrl(`/tasks/${taskId}`), () => HttpResponse.json(detail)))
    const view = renderRedirect(`/inbox/${message.threadId}`)
    await waitFor(() => expect(view.router.state.location.pathname).toBe(`/p/${encodeURIComponent(defaultProject.name)}/tasks/${taskId}`))
    expect(new URLSearchParams(view.router.state.location.search).get('record')).toBe(nodeId)
  })
})

describe('Needs you', () => {
  // The left side lists the same at its top, so the block is there only while that is folded away (left-side.test.tsx).
  beforeEach(() => window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, 'true'))

  it('the Agent list of the phone drawer shows the number waiting for your reply, and screen readers hear how many are questions and how many new messages', async () => {
    const { agent, note, question } = chatSetup()
    const other = makeAgent({ name: 'Testing assistant' })
    server.use(http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pendingOf([note, question]))), ...baseHandlers([agent, other]))
    actAsPhone()
    window.localStorage.setItem(SIDEBAR_EXPANDED_PROJECTS_KEY, JSON.stringify([defaultProject.id]))
    renderRoutes(routes, '/skills')
    await openPhoneDrawer(userEvent.setup())
    const list = await screen.findByRole('list', { name: `Agents in ${defaultProject.name}` })
    const row = await within(list).findByRole('link', { name: /dev-helper/ })
    expect(await within(row).findByText('Needs your reply: 1 question, 1 new message')).toBeInTheDocument()
    expect(within(row).getByText('2')).toBeVisible()
    expect(within(within(list).getByRole('link', { name: /Testing assistant/ })).queryByText(/Needs your reply/)).toBeNull()
  })

  it('the top of the overview lists the questions and new messages for you, questions first, each linking to its chat; the block is hidden when there are none', async () => {
    const { agent, note, question } = chatSetup()
    const { snapshot } = await renderOverview({ handlers: [http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pendingOf([note, question])))] })
    await snapshot([makeAgentOverview({ agentId: agent.id, name: agent.name })])
    const section = await screen.findByRole('region', { name: 'Needs you' })
    const rows = within(section).getAllByRole('link')
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringMatching(/Question.*dev-helper.*Should the expected values follow the new v3 table or the old one\?.*Answer/), expect.stringMatching(/New message.*dev-helper.*server-main is merged.*View/)])
    expect(rows[0]).toHaveAttribute('href', `/agents/${agent.id}/chat`)
    // Desktop keeps flex-1 (basis 0%) so long previews stay on one truncated line; only phones break to a full-width row.
    const preview = within(rows[0]).getByText('Should the expected values follow the new v3 table or the old one?')
    expect(preview).toHaveClass('min-w-0', 'flex-1', 'truncate', 'max-sm:basis-full')
    expect(preview).not.toHaveClass('sm:basis-auto')
  })

  it("a task step's approval links to its card on the task page, not to the Agent's own chat", async () => {
    const detail = makeTaskDetail(defaultProject.id)
    const agent = makeAgent({ name: 'lead' })
    const approval = makeInboxMessage({
      from: agentParty(agent),
      to: consoleParty,
      text: 'Permission request (in a task step, file change): Write index.html',
      whenBusy: null,
      question: { kind: 'permission', permissionRequestId: crypto.randomUUID(), options: [], expiresAt: '2099-01-01T00:00:00Z', state: 'open', answer: null },
      task: { taskId, nodeRunId: nodeId, runtimeId: detail.nodes[1].runtimeId },
    })
    const pending = pendingOf([approval], () => defaultProject.id)
    // An older server can also list a stopped step's approval as unread.
    const ended = makeInboxMessage({
      from: agentParty(agent), to: consoleParty, task: approval.task, text: 'Write old.html',
      question: { ...approval.question!, permissionRequestId: crypto.randomUUID(), state: 'expired' },
    })
    pending.unread.push({ message: summaryOf(ended), projectId: defaultProject.id })
    const { snapshot } = await renderOverview({
      handlers: [http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pending)), http.get(apiUrl(`/tasks/${taskId}`), () => HttpResponse.json(detail))],
    })
    await snapshot([makeAgentOverview({ agentId: agent.id, name: agent.name })])
    const section = await screen.findByRole('region', { name: 'Needs you' })
    const row = await within(section).findByRole('link', { name: /Write index\.html/ })
    await waitFor(() => expect(row).toHaveAttribute('href', `/p/${encodeURIComponent(defaultProject.name)}/tasks/${taskId}?record=${nodeId}`))
    expect(within(section).getAllByRole('listitem')).toHaveLength(1)
  })

  it('compact attention strip: “Needs you” sits above the KPI strip and caps default display to 3 items with an inline expand toggle', async () => {
    const { agent } = chatSetup()
    const messages = [1, 2, 3, 4, 5].map((n) =>
      makeInboxMessage({ from: agentParty(agent), to: consoleParty, text: `Pending note ${n}`, whenBusy: null }),
    )
    const { snapshot, user } = await renderOverview({ handlers: [http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pendingOf(messages)))] })
    await snapshot([makeAgentOverview({ agentId: agent.id, name: agent.name })])
    const pending = await screen.findByRole('region', { name: 'Needs you' })
    const summary = screen.getByRole('list', { name: 'Run status summary' })
    expect(pending.closest('[data-sheet]')).toBe(summary.closest('[data-sheet]'))
    expect(pending.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(pending).toHaveClass(
      'border',
      'border-hairline-strong',
      'bg-surface-subtle',
    )
    expect(within(pending).getAllByRole('link')).toHaveLength(3)
    const expand = within(pending).getByRole('button', { name: 'Show 2 more' })
    await user.click(expand)
    expect(within(pending).getAllByRole('link')).toHaveLength(5)
    await user.click(within(pending).getByRole('button', { name: 'Show fewer' }))
    expect(within(pending).getAllByRole('link')).toHaveLength(3)
  })

  it('with nothing needing you, the overview has no such block', async () => {
    const { snapshot } = await renderOverview()
    await snapshot([makeAgentOverview()])
    await screen.findByRole('region', { name: 'Run status' })
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull()
  })
})

describe('Exchanges between an external identity and you', () => {
  function identitySetup() {
    const identity = makeIdentity({ name: 'ci-bot' }), agent = makeAgent()
    const fromIt = makeInboxMessage({ from: externalParty(identity), to: consoleParty, text: 'The build failed, run it again?', whenBusy: null })
    const toAgent = makeInboxMessage({ from: externalParty(identity), to: agentParty(agent), text: 'Messages to Agents are not here' })
    const inbox = fakeInbox({ messages: [fromIt, toAgent], recipients: { '@ci-bot': externalParty(identity) } })
    server.use(
      ...inbox.handlers, ...baseHandlers([]),
      http.get(apiUrl('/external-identities'), () => HttpResponse.json({ identities: [identity] })),
      http.get(apiUrl('/external-identities/:id'), () => HttpResponse.json(identity)),
      http.get(apiUrl('/external-identities/:id/tokens'), () => HttpResponse.json({ tokens: [] })),
      http.get(apiUrl('/external-identities/:id/inbox'), () => HttpResponse.json({ messages: [fromIt, toAgent].map(summaryOf), nextCursor: null })),
    )
    return { identity, fromIt, inbox }
  }

  it('shows the messages between it and you and can reply to the latest one; a new message starts a new thread to @name', async () => {
    const { identity, fromIt, inbox } = identitySetup()
    const user = userEvent.setup()
    renderRoutes(routes, `/identities/${identity.id}`)
    const section = await screen.findByRole('region', { name: 'Conversation with you' })
    expect(await within(section).findByText('The build failed, run it again?')).toBeVisible()
    expect(within(section).queryByText('Messages to Agents are not here')).toBeNull()
    await user.type(within(section).getByRole('textbox', { name: 'Reply to ci-bot…' }), 'Run it once more')
    await user.click(within(section).getByRole('button', { name: 'Reply' }))
    await waitFor(() => expect(inbox.sent).toEqual([{ text: 'Run it once more', replyTo: fromIt.id }]))
    await user.click(within(section).getByRole('button', { name: 'New message' }))
    await user.type(within(section).getByRole('textbox', { name: 'New message to ci-bot' }), 'Something else')
    await user.click(within(section).getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(inbox.sent.at(-1)).toEqual({ to: '@ci-bot', text: 'Something else' }))
  })
})
