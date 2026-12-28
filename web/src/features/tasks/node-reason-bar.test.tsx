import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { expect, it, vi } from 'vitest'
import { routes } from '@/app/routes'
import type { Schemas } from '@/api/client'
import { tasksPath } from '@/api/tasks'
import { apiUrl, defaultProject, makePermissionRequest, projectsUrl } from '@/test/api'
import { consoleParty, fakeInbox, makeInboxMessage } from '@/test/inbox'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import { makeTaskDetail, nodeId, runId, taskId } from '@/test/tasks'

// The status bar above a step's conversation takes one line: the reason (or the question waiting on you) shows its head,
// and the full text opens on request, so the conversation keeps the room.

const longQuestion = [
  'PR #16 is merged and the control plane is switched, but 4 business services timed out while refreshing before the switch.',
  'Progress so far: the config repository PR is merged, the bootstrap and ingress apps are Synced / Healthy.',
  'Should I keep going with the remaining services or roll back?',
].join('\n')

function setup(change: (node: Schemas['TaskNodeRun'], detail: Schemas['TaskDetail']) => void, withQuestion = false, gate?: Promise<void>, requests: Schemas['PermissionRequest'][] = []) {
  const detail = makeTaskDetail(defaultProject.id, defaultProject.name)
  const node = detail.nodes[1]
  const from: Schemas['InboxParticipant'] = { kind: 'agent', id: node.agentId, name: node.agentName, address: `test-project/${node.agentName}#${taskId}`, deleted: false, pluginId: null, channelId: null }
  const question = makeInboxMessage({ from, to: consoleParty, text: longQuestion, whenBusy: null, task: { taskId, nodeRunId: nodeId, runtimeId: node.runtimeId } })
  question.question = { options: [{ id: '1', label: 'Keep going' }, { id: '2', label: 'Roll back' }], expiresAt: '2099-01-01T00:00:00Z', state: 'open', answer: null }
  if (withQuestion) node.question = { id: question.id, threadId: question.threadId, messageId: question.id, text: question.text, status: 'open', canAnswer: true }
  change(node, detail)
  detail.task = { ...detail.task, status: node.status === 'blocked' ? 'blocked' : node.status === 'waiting' ? 'waiting' : 'running', reason: node.reason, reasonCode: node.reasonCode }
  const inbox = fakeInbox({ messages: withQuestion ? [question] : [] })
  server.use(
    http.get(apiUrl(`/tasks/${taskId}/nodes/:node/permission-requests`), ({ params }) => HttpResponse.json({ taskId, nodeRunId: params.node, runtimeId: node.runtimeId, requests: params.node === nodeId ? requests : [] })),
    ...inbox.handlers, ...baseHandlers([]),
    http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })),
    http.get(apiUrl(`/tasks/${taskId}`), () => HttpResponse.json(detail)),
    http.get(apiUrl(`/tasks/${taskId}/nodes/:node/message-capability`), ({ params }) => HttpResponse.json({ taskId, nodeRunId: params.node, agentId: node.agentId, runtimeId: node.runtimeId, canSend: true, reason: null, handlingHint: null })),
    http.get(apiUrl(`/tasks/${taskId}/nodes/:node/messages`), () => HttpResponse.json({ messages: [], nextCursor: null })),
    http.get(apiUrl(`/tasks/${taskId}/nodes/:node/inbox-messages`), async ({ params }) => { await gate; return HttpResponse.json({ items: params.node === nodeId && withQuestion ? [{ taskId, nodeRunId: nodeId, agentId: node.agentId, runtimeId: node.runtimeId, message: inbox.messages.find((m) => m.id === question.id)!, runLinks: [], notExecuted: null }] : [], nextCursor: null }) }),
  )
  renderRoutes(routes, `${tasksPath(defaultProject.name)}/${taskId}?step=check&record=${nodeId}`)
  return { detail, node, question }
}
const statusBand = () => document.querySelector<HTMLElement>('[data-node-status]')!
const reasonLine = () => statusBand().querySelector<HTMLElement>('[data-node-reason]')

it('while an approval is on the message box, a step also waiting on your answer shows one slim line with the start of the question and Go answer, and no reason note', async () => {
  const { question } = setup((node) => {
    node.status = 'waiting'
    node.reason = null
    node.output = null
  }, true, undefined, [makePermissionRequest({ runId, taskId, nodeRunId: nodeId })])
  await screen.findByRole('heading', { level: 1, name: 'General task acceptance' })
  const line = await waitFor(() => {
    const el = reasonLine()
    if (!el) throw new Error('no reason line yet')
    return el
  })
  expect(line).toHaveAttribute('data-node-reason', 'question')
  expect(within(line).getByText('Waiting for your answer')).toBeVisible()
  // Only the head of the question: its first line, cut at about 60 characters.
  const head = within(line).getByText(/^PR #16 is merged and the control plane is switched, but 4/)
  expect(head.textContent!.length).toBeLessThanOrEqual(61)
  expect(head.textContent).toMatch(/…$/)
  expect(within(statusBand()).queryByRole('note')).toBeNull()
  expect(within(statusBand()).queryByText(/Should I keep going/)).toBeNull()
  expect(within(statusBand()).queryByText('Open question · Open')).toBeNull()
  expect(within(statusBand()).queryByText('Show details')).toBeNull()

  // Go answer reaches the question in the conversation.
  const message = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(`[data-console-message-id="${question.id}"]`)
    if (!el) throw new Error('question not in the conversation yet')
    return el
  })
  const scrolled = vi.spyOn(message, 'scrollIntoView')
  await userEvent.click(within(line).getByRole('button', { name: 'Go answer' }))
  await waitFor(() => expect(scrolled).toHaveBeenCalled())
})

it('a step waiting on your answer has the question on its message box: no status line says it again, and the conversation points to it', async () => {
  const { question } = setup((node) => {
    node.status = 'waiting'
    node.reason = null
    node.output = null
  }, true)
  await screen.findByRole('heading', { level: 1, name: 'General task acceptance' })
  const dock = await waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-box-ask] [data-question-dock]')
    if (!el) throw new Error('the question is not on the message box yet')
    return el
  })
  expect(within(dock).getByText(/Should I keep going/)).toBeVisible()
  expect(within(dock).getByRole('button', { name: 'Roll back' })).toBeEnabled()
  expect(reasonLine()).toBeNull()
  expect(document.querySelector(`[data-console-message-id="${question.id}"] [data-question-pointer]`)).not.toBeNull()
})

it('a blocked step shows its reason on one red line that expands to the full text and collapses again', async () => {
  const reason = 'The turn ended while the build was still running.\nThe last build log says the cache folder is full.\nFree some space, then retry.'
  setup((node) => {
    node.status = 'blocked'
    node.reason = reason
  })
  await screen.findByRole('heading', { level: 1, name: 'General task acceptance' })
  const line = await waitFor(() => {
    const el = reasonLine()
    if (!el) throw new Error('no reason line yet')
    return el
  })
  expect(line).toHaveAttribute('data-node-reason', 'reason')
  expect(line).toHaveAttribute('data-tone', 'red')
  expect(within(line).getByText('The turn ended while the build was still running.', { selector: 'strong' })).toBeVisible()
  expect(within(line).getByText(/The last build log says/).closest('.truncate')).not.toBeNull()
  expect(within(line).getByRole('button', { name: 'Retry current node' })).toBeVisible()
  expect(statusBand().querySelector('[data-node-reason-full]')).toBeNull()

  await userEvent.click(within(line).getByRole('button', { name: 'Expand' }))
  const full = statusBand().querySelector<HTMLElement>('[data-node-reason-full]')!
  expect(full).toBeVisible()
  expect(full.textContent).toBe(reason)
  await userEvent.click(within(line).getByRole('button', { name: 'Collapse' }))
  expect(statusBand().querySelector('[data-node-reason-full]')).toBeNull()
})

it('a lost session shows one red line that expands to what retrying does', async () => {
  setup((node) => {
    node.status = 'blocked'
    node.sessionLost = true
    node.reason = "This step's CLI session was lost: its session file, or the CLI's own record of the session, no longer exists. Retry starts the step in a new session."
  })
  await screen.findByRole('heading', { level: 1, name: 'General task acceptance' })
  const line = await waitFor(() => {
    const el = statusBand().querySelector<HTMLElement>('[data-session-lost]')
    if (!el) throw new Error('no session-lost line yet')
    return el
  })
  expect(line).toHaveAttribute('data-node-reason', 'session-lost')
  expect(line).toHaveAttribute('data-tone', 'red')
  expect(within(line).getByText("This step's CLI session was lost", { selector: 'strong' })).toBeVisible()
  expect(within(line).getByText(/Retrying starts this step in a new session/).closest('.truncate')).not.toBeNull()
  expect(within(line).getByRole('button', { name: 'Retry current node' })).toBeVisible()
  await userEvent.click(within(line).getByRole('button', { name: 'Expand' }))
  expect(statusBand().querySelector('[data-node-reason-full]')).toHaveTextContent(/Retrying starts this step in a new session/)
})

it('a running step with no reason and no question shows no status line', async () => {
  setup((node) => {
    node.status = 'running'
    node.reason = null
    node.output = null
    node.endedAt = null
  })
  await screen.findByRole('heading', { level: 1, name: 'General task acceptance' })
  await screen.findByRole('heading', { level: 2, name: 'Quality check' })
  expect(reasonLine()).toBeNull()
  expect(within(statusBand()).queryByRole('note')).toBeNull()
})

it('Go answer before the question has loaded shows it under the line with Collapse; once it is there, it is on the message box and the line goes', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  setup((node) => {
    node.status = 'waiting'
    node.reason = null
    node.output = null
  }, true, gate)
  await screen.findByRole('heading', { level: 1, name: 'General task acceptance' })
  const line = await waitFor(() => {
    const el = reasonLine()
    if (!el) throw new Error('no reason line yet')
    return el
  })
  const user = userEvent.setup()

  await user.click(within(line).getByRole('button', { name: 'Go answer' }))
  expect(within(statusBand()).getByText(/Should I keep going/)).toBeVisible()
  await user.click(within(line).getByRole('button', { name: 'Collapse' }))
  expect(within(statusBand()).queryByText(/Should I keep going/)).toBeNull()
  expect(within(line).queryByRole('button', { name: 'Collapse' })).toBeNull()

  await user.click(within(line).getByRole('button', { name: 'Go answer' }))
  expect(within(statusBand()).getByText(/Should I keep going/)).toBeVisible()
  release()
  await waitFor(() => expect(document.querySelector('[data-box-ask] [data-question-dock]')).not.toBeNull())
  expect(reasonLine()).toBeNull()
  expect(within(statusBand()).queryByText(/Should I keep going/)).toBeNull()
})

it('a question that is not waiting on you is a small toggle on the line that shows only its state and is named for the question', async () => {
  setup((node) => {
    node.status = 'blocked'
    node.reason = 'The release checks stopped half way.'
  }, true, undefined, [makePermissionRequest({ runId, taskId, nodeRunId: nodeId })])
  await screen.findByRole('heading', { level: 1, name: 'General task acceptance' })
  const line = await waitFor(() => {
    const el = reasonLine()
    if (!el) throw new Error('no reason line yet')
    return el
  })
  const toggle = within(line).getByRole('button', { name: 'Open question · Open' })
  expect(toggle).toHaveTextContent(/^Open$/)
  expect(toggle).toHaveAttribute('title', 'Open question · Open')
  expect(within(line).getByRole('button', { name: 'Retry current node' })).toBeVisible()
  await userEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(within(statusBand()).getByText(/Should I keep going/)).toBeVisible()
})
