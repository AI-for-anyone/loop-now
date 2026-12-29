import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { agentParty, consoleParty, externalParty, makeInboxMessage } from '@/test/inbox'
import { firstLine, placeOf, standsOn, waitingThing } from './waiting'

const item = (over: Partial<Schemas['InboxMessage']>): Schemas['InboxPendingItem'] => {
  const message = makeInboxMessage({ from: agentParty({ id: 'a1', name: 'builder', address: 'default/web/builder' }), to: consoleParty, ...over })
  return { message: { ...message, preview: message.text }, projectId: null }
}
const permission = { kind: 'permission' as const, permissionRequestId: 'p1', options: [], expiresAt: '2026-12-29T00:00:00Z', state: 'open' as const, answer: null }

describe('what waits for the person', () => {
  it('says what an approval is about, not the server sentence', () => {
    const thing = waitingThing(item({ text: 'Permission request (in a reply, file change): notes.ts\n\n+ a\n\nApprove or Reject.', question: permission }), () => undefined)
    expect(thing).toMatchObject({ kind: 'approval', title: 'Edit files', sub: 'builder · notes.ts' })
  })

  it('names the task of an approval in a step', () => {
    const task = { taskId: 't1', nodeRunId: 'n1', runtimeId: null } as unknown as Schemas['InboxTaskRef']
    const thing = waitingThing(item({ text: 'Permission request (in a task step, command): Run npm test', question: permission, task }), () => ({ number: 7, title: 'Pin notes' }))
    expect(thing).toMatchObject({ title: 'Run a command', sub: 'builder · #7 · npm test' })
  })

  it('names the task a question is about', () => {
    const task = { taskId: 't1', nodeRunId: 'n1', runtimeId: null } as unknown as Schemas['InboxTaskRef']
    expect(waitingThing(item({ text: 'How many?', task }), () => ({ number: 7, title: 'Pin notes' }))).toMatchObject({ title: 'How many?', sub: 'builder · #7 Pin notes' })
  })

  it('falls back to plain words when the text is not the known sentence', () => {
    expect(waitingThing(item({ text: 'Something else', question: permission }), () => undefined)).toMatchObject({ title: 'Needs your approval', sub: 'builder' })
  })

  it('shows the first line of a question without Markdown marks', () => {
    expect(waitingThing(item({ text: '\n## How **many** [notes](https://x.test)?\nMore' }), () => undefined)).toMatchObject({ kind: 'question', title: 'How many notes?', sub: 'builder' })
    expect(firstLine('- `a`')).toBe('a')
  })

  it('a message that asks nothing says who wrote it, and in which task', () => {
    const task = { taskId: 't1', nodeRunId: 'n1', runtimeId: null } as unknown as Schemas['InboxTaskRef']
    expect(waitingThing(item({ text: '**Refund** checked\n\nAll 404' }), () => undefined, 'message')).toMatchObject({ kind: 'message', title: 'Refund checked', sub: 'builder wrote to you' })
    expect(waitingThing(item({ text: 'Done', task }), () => ({ number: 7, title: 'Pin notes' }), 'message')).toMatchObject({ sub: 'builder wrote to you · #7 Pin notes' })
    expect(waitingThing(item({ text: '' }), () => undefined, 'message').title).toBe('A message')
  })

  it('the first line keeps names, paths and code as they are written, and passes over marks that say nothing', () => {
    expect(firstLine('`task_conflict` in ~/Loop Now/__init__.py and _this_ one')).toBe('task_conflict in ~/Loop Now/__init__.py and this one')
    expect(firstLine('---\n```sh\nnpm test\n```')).toBe('npm test')
    expect(firstLine('![shot](a.png) ~~old~~ **`new_name`**')).toBe('shot old new_name')
  })
})

describe('where a message stands', () => {
  const project = { id: 'p1', name: 'web app' } as Schemas['Project']
  const task = { taskId: 't1', nodeRunId: 'n1', runtimeId: null } as unknown as Schemas['InboxTaskRef']
  const from = (party: Schemas['InboxParticipant'], over = {}) => ({ ...item({ from: party, ...over }), projectId: 'p1' })
  const agent = agentParty({ id: 'a1', name: 'builder', address: 'default/web/builder' })
  const plugin = { ...agent, kind: 'plugin' as const, id: null, pluginId: 'ci', channelId: 'main' }

  it('leads to the step, the conversation or the page of the outside identity, and else nowhere', () => {
    expect(placeOf(from(agent, { task }), [project])).toBe('/p/web%20app/tasks/t1?record=n1')
    expect(placeOf(from(agent), [project])).toBe('/agents/a1/chat')
    expect(placeOf(from({ ...agent, deleted: true }), [project])).toBeNull()
    expect(placeOf(from(externalParty({ id: 'x1', name: 'ci-bot' })), [project])).toBe('/identities/x1')
    expect(placeOf(from(plugin), [project])).toBeNull()
  })

  it('knows the page it stands on', () => {
    expect(standsOn(from(agent).message, '/p/web%20app/agents/a1/chat')).toBe(true)
    expect(standsOn(from(agent).message, '/p/web%20app/agents/a1/config')).toBe(false)
    expect(standsOn(from(agent).message, '/p/web%20app/agents/a2/chat')).toBe(false)
    expect(standsOn(from(agent, { task }).message, '/p/web%20app/tasks/t1')).toBe(true)
    expect(standsOn(from(agent, { task }).message, '/p/web%20app/agents/a1/chat')).toBe(false)
    expect(standsOn(from(externalParty({ id: 'x1', name: 'ci-bot' })).message, '/identities/x1')).toBe(true)
    expect(standsOn(from(plugin).message, '/plugins')).toBe(false)
  })
})
