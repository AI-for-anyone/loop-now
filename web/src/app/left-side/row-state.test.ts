import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { makeActivity, makeAgent, makeTaskStep, toListItem } from '@/test/api'
import { agentParty, consoleParty, externalParty, makeInboxMessage, summaryOf } from '@/test/inbox'
import { makeTaskDetail } from '@/test/tasks'
import { agentRowState, taskLines, taskRowState, unreadNotes } from './row-state'

const at = '2026-10-12T08:00:00Z'
const agent = (overrides: Partial<Schemas['AgentListItem']> = {}) => ({ ...toListItem(makeAgent()), ...overrides })

describe('agentRowState', () => {
  it('waiting comes before everything, and says for what', () => {
    const waiting = (kind: 'approval' | 'question') => agentRowState(agent({ busy: true, activity: makeActivity({ state: 'waiting', kind, at }) }))
    expect(waiting('approval')).toEqual({ tone: 'wait', at, line: 'Stopped for your approval' })
    expect(waiting('question').line).toBe('Waits for your answer')
  })

  it('working says the command, the tool, or that it thinks', () => {
    const busy = (overrides: Partial<Schemas['AgentActivity']>) => agentRowState(agent({ activity: makeActivity({ state: 'busy', at, ...overrides }) }))
    expect(busy({ kind: 'command', text: 'npm test' })).toEqual({ tone: 'busy', at: null, line: 'Running npm test' })
    expect(busy({ kind: 'tool', text: 'notes.ts' }).line).toBe('Using notes.ts')
    expect(busy({}).line).toBe('Thinking')
    // A server that does not say what it does yet: the old flag still counts.
    expect(agentRowState(agent({ busy: true })).line).toBe('Thinking')
    // The Agent just started again and its activity still tells of the last reply: that reply is not what it does now.
    expect(agentRowState(agent({ busy: true, activity: makeActivity({ state: 'done', at, text: 'Old words', unseen: true }) }))).toEqual({ tone: 'busy', at: null, line: 'Thinking' })
  })

  it('a failed or finished reply stands out only until it is seen', () => {
    const ended = (state: 'failed' | 'done', unseen: boolean, text: string | null = 'All tests pass') => agentRowState(agent({ activity: makeActivity({ state, at, text, unseen }) }))
    expect(ended('failed', true, 'model not found')).toEqual({ tone: 'failed', at, line: 'Not finished: model not found' })
    expect(ended('failed', false, null)).toEqual({ tone: 'rest', at, line: 'Not finished' })
    expect(ended('failed', true, 'The server restarted before the reply ended.').line).toBe('Cut off: the server restarted')
    expect(ended('done', true)).toEqual({ tone: 'fresh', at, line: 'All tests pass' })
    expect(ended('done', false)).toEqual({ tone: 'rest', at, line: 'All tests pass' })
    expect(ended('done', false, null).line).toBe('Done')
  })

  it('a message to the person makes the row green, below work and above background work and sleep', () => {
    const note = { at: '2026-10-12T09:00:00Z', preview: 'The report is ready' }
    const asleep = { state: 'sleeping', wakeAt: '2026-10-12T10:00:00Z', reason: null } as Schemas['SleepInfo']
    expect(agentRowState(agent({ backgroundTaskCount: 2, sleep: asleep }), note)).toEqual({ tone: 'fresh', at: note.at, line: note.preview })
    expect(agentRowState(agent({ busy: true }), note).tone).toBe('busy')
    expect(agentRowState(agent({ backgroundTaskCount: 2, sleep: asleep })).tone).toBe('background')
    const sleeping = agentRowState(agent({ sleep: asleep }))
    expect(sleeping.tone).toBe('sleep')
    expect(sleeping.line).toMatch(/^Asleep until /)
  })

  it('an Agent that never replied says so', () => {
    expect(agentRowState(agent())).toEqual({ tone: 'rest', at: null, line: 'No messages yet' })
  })

  it('is the same whether or not the Agent works or waits in a task', () => {
    const conversations: Partial<Schemas['AgentListItem']>[] = [
      {},
      { activity: makeActivity({ state: 'done', at, text: 'All tests pass', unseen: true }) },
      { busy: true, activity: makeActivity({ state: 'busy', at }) },
      { backgroundTaskCount: 1 },
    ]
    for (const conversation of conversations) {
      for (const waiting of [false, true]) expect(agentRowState(agent({ ...conversation, taskSteps: [makeTaskStep({ waiting })] }))).toEqual(agentRowState(agent(conversation)))
    }
  })
})

describe('taskLines', () => {
  it('names each task the Agent has a step in, and says which one waits', () => {
    const steps = [makeTaskStep(), makeTaskStep({ taskId: 'task-9', number: 9, stepTitle: 'Merge', waiting: true }), makeTaskStep({ taskId: 'task-12', number: 12, stepTitle: '' })]
    expect(taskLines(agent({ taskSteps: steps }))).toEqual(['Working on #7: Review', 'Waits for you in #9: Merge', 'Working on #12'])
    expect(taskLines(agent())).toEqual([])
  })
})

describe('taskRowState', () => {
  const task = (overrides: Partial<Schemas['TaskSummary']> = {}): Schemas['TaskSummary'] => ({ ...makeTaskDetail('p', 'P').task, status: 'running', currentNodes: [], currentStepTitle: null, currentAgentId: null, reason: null, reasonCode: null, ...overrides })
  const node = (stepTitle: string, agentId: string) => ({ nodeRunId: `n-${stepTitle}`, stepId: stepTitle, stepTitle, agentId, branch: null }) as Schemas['TaskSummary']['currentNodes'][number]
  const nameOf = (id: string) => (id === 'a1' ? 'reviewer' : undefined)

  it('says who does which step, and how many at once', () => {
    expect(taskRowState(task({ currentNodes: [node('Review', 'a1')] }), nameOf, false)).toMatchObject({ tone: 'busy', line: 'reviewer: Review' })
    expect(taskRowState(task({ currentNodes: [node('Review', 'gone')] }), nameOf, false).line).toBe('Review')
    expect(taskRowState(task({ currentNodes: [node('A', 'a1'), node('B', 'a1')] }), nameOf, false).line).toBe('2 steps at once')
    expect(taskRowState(task({ status: 'preparing' }), nameOf, false).line).toBe('Getting ready')
  })

  it('amber only when it waits for the person; blocked is red with its reason', () => {
    const waiting = task({ status: 'waiting', currentNodes: [node('Review', 'a1')] })
    expect(taskRowState(waiting, nameOf, true)).toMatchObject({ tone: 'wait', line: 'Review waits for you' })
    expect(taskRowState(waiting, nameOf, false)).toMatchObject({ tone: 'rest', line: 'Review is waiting' })
    expect(taskRowState(task({ status: 'blocked', reason: 'Could not merge' }), nameOf, true)).toMatchObject({ tone: 'failed', line: 'Could not merge' })
    expect(taskRowState(task({ status: 'blocked', reasonCode: 'session_lost', reason: 'x' }), nameOf, false).line).toBe(t.tasks.reasons.session_lost)
  })
})

describe('unreadNotes', () => {
  it('keeps the newest of each Agent and task; what came from outside has no row there', () => {
    const writer = agentParty({ id: 'a1', name: 'writer', address: null })
    const item = (message: ReturnType<typeof makeInboxMessage>) => ({ message: summaryOf(message), projectId: null })
    const old = makeInboxMessage({ from: writer, to: consoleParty, text: 'Old' })
    const fresh = makeInboxMessage({ from: writer, to: consoleParty, text: 'New' })
    const step = makeInboxMessage({ from: writer, to: consoleParty, text: 'From a step', task: { taskId: 't1', nodeRunId: 'n1', runtimeId: 'r1' } as never })
    const outsider = makeInboxMessage({ from: externalParty({ id: 'x', name: 'ci-bot' }), to: consoleParty })
    const notes = unreadNotes([item(old), item(fresh), item(step), item(outsider)])
    expect(notes.agents.get('a1')?.preview).toBe('New')
    expect(notes.tasks.get('t1')?.preview).toBe('From a step')
    expect([notes.agents.size, notes.tasks.size]).toEqual([1, 1])
  })
})

describe('time words', () => {
  const now = new Date(2026, 9, 15, 12, 0).getTime()
  const ago = (...args: [number, number, number, number, number]) => new Date(...args).toISOString()
  it('minutes, the time today, yesterday, the weekday, then the date', () => {
    expect(t.leftSide.when(ago(2026, 9, 15, 11, 58), now)).toBe('2m')
    expect(t.leftSide.when(ago(2026, 9, 15, 9, 12), now)).toBe('09:12')
    expect(t.leftSide.when(ago(2026, 9, 14, 23, 50), now)).toBe('Yest.')
    expect(t.leftSide.when(ago(2026, 9, 12, 9, 0), now)).toBe('Mon')
    expect(t.leftSide.when(ago(2026, 8, 1, 9, 0), now)).toBe('9/1')
    expect([0, 90_000, 3 * 3600_000, 50 * 3600_000].map(t.leftSide.since)).toEqual(['now', '1m', '3h', '2d'])
  })
})
