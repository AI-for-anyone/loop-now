import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { apiUrl, makeAgent, makeMessage, makePermissionRequest, makeRun, makeStatus } from '@/test/api'
import { renderChat } from '@/test/chat'

const guide = makeAgent({ name: 'Guide', projectId: null, scope: 'platform', model: { provider: 'claude-code', modelId: 'sonnet' }, runtime: 'claude-code', permissionMode: 'supervised' })
const running = makeRun({ status: 'running', endedAt: null })
const asker: Schemas['PermissionManageAsker'] = { agentId: guide.id, name: 'Guide', projectId: null, projectName: null, isManager: false, permissionMode: 'supervised' }

const manage = (over: Partial<Schemas['PermissionManage']>): Schemas['PermissionManage'] => ({
  action: 'create_agent',
  target: { kind: 'agent', id: null, name: 'lead', projectId: '0192f1a2-0000-7000-8000-0000000000a1', projectName: 'hello-world' },
  asker,
  changes: [],
  createsFolder: false,
  ...over,
})

const createManager = makePermissionRequest({
  agentId: guide.id,
  runId: running.id,
  kind: 'manage',
  title: 'Guide wants to create the Agent lead in the project hello-world as its Manager',
  detail: null,
  manage: manage({
    changes: [
      { field: 'name', from: null, to: 'lead' },
      { field: 'project', from: null, to: 'hello-world' },
      { field: 'model', from: null, to: 'claude-code/sonnet' },
      { field: 'permissionMode', from: null, to: 'supervised' },
      { field: 'manager', from: null, to: 'lead' },
      { field: 'prompt', from: null, to: 'You plan the work.' },
    ],
  }),
})

const deleteAgent = makePermissionRequest({
  agentId: guide.id,
  runId: running.id,
  kind: 'manage',
  title: 'Guide wants to delete the Agent old-helper',
  detail: null,
  manage: manage({ action: 'delete_agent', target: { kind: 'agent', id: '0192f1a2-0000-7000-8000-0000000000b1', name: 'old-helper', projectId: null, projectName: null }, changes: [{ field: 'name', from: 'old-helper', to: null }] }),
})

const snapshot = (requests: Schemas['PermissionRequest'][]) => ({ status: makeStatus(guide.id, { busy: true, currentRun: running, permissionRequests: requests }), currentText: 'Step 2.', queuedRuns: [], queueItems: [] })

const cardOf = (heading: string) => screen.getByRole('heading', { name: heading }).closest('[data-permission-request]') as HTMLElement

describe('An Agent asking to change projects or Agents', () => {
  it('shows exactly what changes, who asks, and why it asks; Approve leaves one line saying what was done and who approved it', async () => {
    const calls: unknown[] = []
    const answer = http.post(apiUrl('/permission-requests/:id/answer'), async ({ request }) => {
      calls.push(await request.json())
      return HttpResponse.json({ ...createManager, state: 'approved', answeredAt: '2026-10-12T08:01:00Z', answeredVia: 'this_computer' })
    })
    const { user, emit } = await renderChat({ agent: guide, messages: [makeMessage({ text: 'Set up my first project', run: running })], handlers: [answer] })
    await emit('snapshot', snapshot([createManager]))
    const card = cardOf('Guide wants to create an Agent and make it the Manager')
    const row = (label: string) => within(card).getByText(label).closest('[data-field]') as HTMLElement
    expect(row('Name')).toHaveTextContent('lead')
    expect(row('Project')).toHaveTextContent('hello-world')
    expect(row('Asks before acting')).toHaveTextContent('Supervised')
    expect(row('Asks before acting')).toHaveTextContent('same as Guide')
    expect(row('Role')).toHaveTextContent('Manager of this project')
    expect(row('Prompt')).toHaveTextContent('You plan the work.')
    expect(within(card).getByText('Guide · global Agent')).toBeInTheDocument()
    expect(within(card).getByText(/It can never hand out more access than it has/)).toBeInTheDocument()

    await user.click(within(card).getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(calls).toEqual([{ decision: 'approve' }]))
    const line = (await screen.findByText('Create the Agent lead')).closest('[data-manage-record]') as HTMLElement
    expect(line).toHaveTextContent('Approved')
    expect(line).toHaveTextContent('Create the Agent lead')
    expect(line).toHaveTextContent('by you')
  })

  it('a Prompt that changes shows the lines removed and added, not only the new text', async () => {
    const changePrompt = makePermissionRequest({
      agentId: guide.id,
      runId: running.id,
      kind: 'manage',
      title: 'Guide wants to change the Agent writer',
      detail: null,
      manage: manage({
        action: 'update_agent',
        target: { kind: 'agent', id: '0192f1a2-0000-7000-8000-0000000000c1', name: 'writer', projectId: null, projectName: null },
        changes: [{ field: 'prompt', from: '…Check the tests.\nWrite in US English.\n', to: '…Check the tests.\nWrite in UK English.\n' }],
      }),
    })
    const { emit } = await renderChat({ agent: guide, messages: [makeMessage({ text: 'Make writer use UK English', run: running })] })
    await emit('snapshot', snapshot([changePrompt]))
    const prompt = (await screen.findByRole('heading', { name: /change the Agent “writer”/ })).closest('[data-permission-request]')!.querySelector('[data-field="prompt"]') as HTMLElement
    expect(within(prompt).getByText('Write in US English.')).toHaveAttribute('data-diff-line', 'removed')
    expect(within(prompt).getByText('Write in UK English.')).toHaveAttribute('data-diff-line', 'added')
    expect(within(prompt).getByText('…Check the tests.')).toHaveAttribute('data-diff-line', 'same')
  })

  it('a delete is red, says what goes and what stays, and its button says Delete', async () => {
    const { emit } = await renderChat({ agent: guide, messages: [makeMessage({ text: 'Tidy up', run: running })] })
    await emit('snapshot', snapshot([deleteAgent]))
    const card = cardOf('Guide wants to delete the Agent “old-helper”')
    expect(card).toHaveAttribute('data-manage', 'delete_agent')
    expect(within(card).getByText(/Deleting always asks you, even in full access/)).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Delete' })).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  it('answered requests stay in the reply as one line each: approved, rejected with the reason, done in full access, or not answered', async () => {
    const answered = (state: Schemas['PermissionRequest']['state'], via: Schemas['PermissionRequest']['answeredVia'], reason: string | null, name: string, action: Schemas['PermissionManage']['action']) =>
      makePermissionRequest({
        agentId: guide.id,
        runId: running.id,
        kind: 'manage',
        state,
        answeredVia: via,
        reason,
        answeredAt: '2026-10-12T08:01:00Z',
        manage: manage({ action, target: { kind: action.endsWith('project') ? 'project' : 'agent', id: null, name, projectId: null, projectName: null } }),
      })
    const done = makeRun({
      manageRequests: [
        answered('approved', 'this_computer', null, 'hello-world', 'create_project'),
        answered('rejected', 'remote', 'Keep it for now', 'old-helper', 'delete_agent'),
        answered('approved', 'full_mode', null, 'reviewer', 'create_agent'),
        answered('cancelled', null, 'timed_out', 'helper', 'update_agent'),
      ],
    })
    await renderChat({ agent: guide, messages: [makeMessage({ text: 'Set up', run: done })] })
    const lines = (await screen.findAllByText(/project hello-world|Agent old-helper|Agent reviewer|Agent helper/)).map((node) => node.closest('[data-manage-record]')?.textContent)
    expect(lines).toEqual([
      expect.stringMatching(/Approved.*Create the project hello-world.*by you/),
      expect.stringMatching(/Rejected.*Delete the Agent old-helper.*by you, on another device.*Reason: Keep it for now/),
      expect.stringMatching(/Approved.*Create the Agent reviewer.*full access, not asked/),
      expect.stringMatching(/No answer.*Change the Agent helper.*no answer in 9 minutes/),
    ])
  })
})
