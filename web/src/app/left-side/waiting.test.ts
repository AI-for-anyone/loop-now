import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { agentParty, consoleParty, makeInboxMessage } from '@/test/inbox'
import { firstLine, waitingThing } from './waiting'

const item = (over: Partial<Schemas['InboxMessage']>): Schemas['InboxPendingItem'] => {
  const message = makeInboxMessage({ from: agentParty({ id: 'a1', name: 'builder', address: 'default/web/builder' }), to: consoleParty, ...over })
  return { message: { ...message, preview: message.text }, projectId: null }
}
const permission = { kind: 'permission' as const, permissionRequestId: 'p1', options: [], expiresAt: '2026-12-29T00:00:00Z', state: 'open' as const, answer: null }

describe('what waits for the person', () => {
  it('says what an approval is about, not the server sentence', () => {
    const thing = waitingThing(item({ text: 'Permission request (in a reply, file change): notes.ts\n\n+ a\n\nApprove or Reject.', question: permission }), () => undefined)
    expect(thing).toMatchObject({ approval: true, title: 'Edit files', sub: 'builder · notes.ts' })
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
    expect(waitingThing(item({ text: '\n## How **many** [notes](https://x.test)?\nMore' }), () => undefined)).toMatchObject({ approval: false, title: 'How many notes?', sub: 'builder' })
    expect(firstLine('- `a`')).toBe('a')
  })
})
