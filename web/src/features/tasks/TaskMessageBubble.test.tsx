import { screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { apiUrl } from '@/test/api'
import { renderWithQuery } from '@/test/render'
import { withCodex } from '@/test/runtimes'
import { server } from '@/test/server'
import { makeTaskMessage } from '@/test/tasks'
import { TaskMessageBubble } from './TaskMessageBubble'

const agent = { id: 'agent', name: 'task-checker' }
const sleepId = '00000000-0000-7000-8000-000000005101'
// The old Chinese wake sentence and old Chinese errorMessage cases are in src/zh-CN/features/tasks/TaskMessageBubble.zh.test.tsx.
it.each([
  ['English (current)', `Platform notice: your sleep is due; continue in the original conversation. sleepId=${sleepId}; note: wait for the review bot`],
])('task node sleep_wake is the same platform stamp: no sticky card, instruction text or sleep ID inline — %s', (_, text) => {
  const message = { ...makeTaskMessage(), role: 'user' as const, origin: 'sleep_wake' as const, wakeSleepId: sleepId, text }
  renderWithQuery(<TaskMessageBubble message={message} agent={agent} />)
  const note = screen.getByRole('note', { name: "Time's up: task-checker is back on it" })
  expect(note).toHaveAttribute('data-platform-stamp', 'wake')
  expect(note).not.toHaveTextContent(/Platform notice|5101|review bot/u)
  expect(note.querySelector('[title]')).toHaveAttribute('title', `wait for the review bot\nSleep ${sleepId}`)
  expect(note.className).not.toMatch(/riso-tilt/)
})
it('a task inbox reminder is the platform stamp: the platform instruction is only the tooltip, and there is no link', () => {
  const text = 'You have new Inbox messages. Use loopctl to list the summaries first, then read them one by one.'
  renderWithQuery(<TaskMessageBubble message={{ ...makeTaskMessage(), role: 'user', origin: 'inbox_reminder', text }} agent={agent} />)
  const note = screen.getByRole('note', { name: 'New Inbox message' })
  expect(note).toHaveAttribute('data-platform-stamp', 'message')
  expect(note).not.toHaveTextContent('loopctl')
  expect(note.querySelector('[title]')).toHaveAttribute('title', text)
  expect(note.querySelector('a')).toBeNull()
  expect(note.closest('article')).toBeNull()
})
it('a task inbox reminder that woke the node early says so plainly', () => {
  renderWithQuery(<TaskMessageBubble message={{ ...makeTaskMessage(), role: 'user', origin: 'inbox_reminder', text: 'You have new Inbox messages.', wakeSleepId: sleepId }} agent={agent} />)
  const note = screen.getByRole('note', { name: 'A new message woke task-checker early' })
  expect(note).toHaveAttribute('data-platform-stamp', 'message-woke')
  expect(note).not.toHaveTextContent(/sleep|5101/iu)
})
it('the step message from the task (task_node) keeps its Platform card', () => {
  renderWithQuery(<TaskMessageBubble message={{ ...makeTaskMessage(), role: 'user', origin: 'task_node', text: 'Implement the plan' }} agent={agent} />)
  expect(screen.getByRole('note')).toHaveTextContent(/^Platform\s*Implement the plan$/u)
  expect(screen.getByRole('note')).not.toHaveAttribute('data-platform-stamp')
})
it('a console message that woke the node early carries only a small tag', () => {
  renderWithQuery(<TaskMessageBubble message={{ ...makeTaskMessage(), role: 'user', origin: 'console_node', text: 'look at this first', wakeSleepId: sleepId }} agent={agent} />)
  expect(screen.getByText('Woke early').closest('[data-early-wake]')).toHaveAttribute('title', `Sleep ${sleepId}`)
  expect(screen.queryByText(/Wake ref|5101/u)).toBeNull()
})
it.each([
  ['session_missing', 'failed', "This step's CLI session was lost. Retrying the step starts it in a new session."],
  ['task_conflict', 'interrupted', 'The node or its conditions changed, so this message didn\'t run'],
  ['server_restarted', 'interrupted', "The server restarted; this turn wasn't replayed"],
  ['pi_exited', 'failed', 'Agent process exited unexpectedly'],
] as const)('a task turn with errorCode %s shows only its copy: the server text just restates the code', (errorCode, status, label) => {
  renderWithQuery(<TaskMessageBubble message={{ ...makeTaskMessage(), role: 'assistant', status, errorCode, errorMessage: 'The Pi process exited while replying.' }} agent={agent} />)
  expect(screen.getByText(label)).toBeInTheDocument()
  expect(screen.queryByText(/Run error|while replying/)).toBeNull()
})
it("a runtime failure names the runtime the task instance ran the turn on", async () => {
  server.use(http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withCodex())))
  renderWithQuery(<TaskMessageBubble message={{ ...makeTaskMessage(), role: 'assistant', status: 'failed', runtime: 'codex', errorCode: 'runtime_login_required', errorMessage: 'unauthorized' }} agent={agent} />)
  expect(await screen.findByText("Codex isn't logged in on this computer, or its login has expired: log in again in a terminal there, then try again")).toBeInTheDocument()
})
it.each([
  ['an unknown code', 'some_new_code', 'The task turn failed.'],
])('with %s the server text is the fallback, in English for current turns', (_, errorCode, errorMessage) => {
  renderWithQuery(<TaskMessageBubble message={{ ...makeTaskMessage(), role: 'assistant', status: 'failed', errorCode, errorMessage }} agent={agent} />)
  expect(screen.getByText(`Run error · ${errorMessage}`)).toBeInTheDocument()
})
it('a long message of the person in a task step folds like in Agent chat', () => {
  // jsdom has no layout: the message's text is given the height of 300 lines (16px × 1.7 each).
  const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-fold-text') || this.hasAttribute('data-fold-content') ? 300 * 27.2 : 0
  })
  try {
    const text = Array.from({ length: 300 }, (_, i) => `#${i + 1} Verifying Checksum`).join('\n')
    renderWithQuery(<TaskMessageBubble message={{ ...makeTaskMessage(), role: 'user', origin: 'console_node', text }} agent={agent} />)
    expect(screen.getByRole('button', { name: 'Show more (300 lines)' })).toHaveAttribute('aria-expanded', 'false')
  } finally {
    height.mockRestore()
  }
})
