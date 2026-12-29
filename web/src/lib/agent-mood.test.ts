import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { makeActivity, makeAgent, makeTaskStep, toListItem } from '@/test/api'
import { agentMood } from './agent-mood'

const asleep = { state: 'sleeping' } as Schemas['SleepInfo']

describe('agentMood', () => {
  it('waiting comes before work, work before a new reply, a new reply before sleep', () => {
    expect(agentMood({ activity: makeActivity({ state: 'waiting' }), busy: true, sleep: null })).toBe('wait')
    expect(agentMood({ activity: makeActivity(), busy: true, sleep: null })).toBe('busy')
    expect(agentMood({ activity: makeActivity({ state: 'busy' }), busy: false, sleep: asleep })).toBe('busy')
    expect(agentMood({ activity: makeActivity({ state: 'done', unseen: true }), busy: false, sleep: asleep })).toBe('happy')
    expect(agentMood({ activity: makeActivity({ state: 'done' }), busy: false, sleep: asleep })).toBe('sleep')
  })

  it('is about the conversation: work and questions in a task do not change it', () => {
    const inTask = { ...toListItem(makeAgent()), taskSteps: [makeTaskStep({ waiting: true })] }
    expect(agentMood(inTask)).toBe('idle')
    expect(agentMood({ ...inTask, activity: makeActivity({ state: 'done', unseen: true }) })).toBe('happy')
    expect(agentMood({ ...inTask, sleep: asleep })).toBe('sleep')
  })

  it('rests with nothing to show, and after a failed reply', () => {
    expect(agentMood({ activity: makeActivity(), busy: false, sleep: null })).toBe('idle')
    expect(agentMood({ activity: makeActivity({ state: 'failed', unseen: true }), busy: false, sleep: null })).toBe('idle')
  })
})
