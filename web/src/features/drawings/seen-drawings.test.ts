import { beforeEach, describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { createSeenDrawings, SEEN_DRAWINGS_KEY } from './seen-drawings'

const agent: Schemas['DrawingActor'] = { kind: 'agent', agentId: 'a', agentName: 'web' }
const person: Schemas['DrawingActor'] = { kind: 'person', agentId: null, agentName: null }
const drawing = (id: string, minute: number, updatedBy = agent) => ({ id, updatedAt: `2026-12-29T08:${String(minute).padStart(2, '0')}:00Z`, updatedBy })

beforeEach(() => window.localStorage.clear())

describe('which drawings an Agent changed and the person has not looked at', () => {
  it('begins with everything looked at: a browser that is new does not mark old drawings', () => {
    const seen = createSeenDrawings()
    seen.begin([drawing('one', 1)])
    expect(seen.unseen(drawing('one', 1))).toBe(false)
  })

  it('marks one an Agent changes or makes, until it is looked at as it is then', () => {
    const seen = createSeenDrawings()
    seen.begin([drawing('one', 1)])
    expect(seen.unseen(drawing('one', 2))).toBe(true)
    expect(seen.unseen(drawing('two', 2))).toBe(true)
    seen.look(drawing('one', 2))
    expect(seen.unseen(drawing('one', 2))).toBe(false)
    expect(seen.unseen(drawing('one', 3))).toBe(true)
  })

  it('never marks what a person or a file changed', () => {
    const seen = createSeenDrawings()
    seen.begin([])
    expect(seen.unseen(drawing('one', 2, person))).toBe(false)
    expect(seen.unseen(drawing('one', 2, { kind: 'file', agentId: null, agentName: null }))).toBe(false)
  })

  it('says nothing before the list has come once', () => {
    expect(createSeenDrawings().unseen(drawing('one', 2))).toBe(false)
  })

  it('remembers it over a reload, where a later list does not count as looked at', () => {
    const before = createSeenDrawings()
    before.begin([drawing('one', 1)])
    const after = createSeenDrawings()
    after.begin([drawing('one', 5), drawing('two', 5)])
    expect(after.unseen(drawing('one', 5))).toBe(true)
    expect(after.unseen(drawing('two', 5))).toBe(true)
  })

  it('forgets drawings that are gone when it writes', () => {
    const seen = createSeenDrawings()
    seen.begin([drawing('one', 1), drawing('two', 1)])
    seen.begin([drawing('two', 1)])
    seen.look(drawing('two', 2))
    expect(Object.keys(JSON.parse(window.localStorage.getItem(SEEN_DRAWINGS_KEY)!))).toEqual(['two'])
  })

  it('tells its listeners of a look here and in another window', () => {
    const seen = createSeenDrawings()
    seen.begin([drawing('one', 1)])
    let told = 0
    const stop = seen.subscribe(() => told++)
    seen.look(drawing('one', 2))
    seen.look(drawing('one', 2))
    expect(told).toBe(1)
    window.localStorage.setItem(SEEN_DRAWINGS_KEY, JSON.stringify({ one: drawing('one', 9).updatedAt }))
    window.dispatchEvent(new StorageEvent('storage', { key: SEEN_DRAWINGS_KEY }))
    expect(told).toBe(2)
    expect(seen.unseen(drawing('one', 9))).toBe(false)
    stop()
  })

  it('works without storage and with rubbish in it', () => {
    window.localStorage.setItem(SEEN_DRAWINGS_KEY, '[1')
    const seen = createSeenDrawings()
    seen.begin([drawing('one', 1)])
    expect(seen.unseen(drawing('one', 2))).toBe(true)
  })
})
