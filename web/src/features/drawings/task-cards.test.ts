import { describe, expect, it } from 'vitest'
import { element } from '@/test/drawings'
import { taskAt, taskOfChosen } from './task-cards'

const task = '00000000-0000-7000-8000-000000000726'
const other = '00000000-0000-7000-8000-000000000727'
const of = (id: string) => ({ customData: { loopNow: { task: id } } })
const box = (id: string, x: number, more = {}) => element(id, 1, { x, y: 0, width: 100, height: 50, ...more })

const elements = [box('card', 0, of(task)), box('words', 10, { type: 'text', width: 60, height: 20, ...of(task) }), box('next', 200, of(other)), box('note', 400), box('gone', 600, { ...of(other), isDeleted: true })]

describe('the task of what is chosen', () => {
  const chosen = (...ids: string[]) => taskOfChosen(elements, Object.fromEntries(ids.map((id) => [id, true as const])))

  it('is that of the card, also when something without a task is chosen with it', () => {
    expect(chosen('card', 'words')).toBe(task)
    expect(chosen('words', 'note')).toBe(task)
  })

  it('is none without a card, with a deleted one, and with the cards of two tasks', () => {
    expect(chosen()).toBeNull()
    expect(chosen('note')).toBeNull()
    expect(chosen('gone')).toBeNull()
    expect(chosen('card', 'next')).toBeNull()
  })

  it('is none when a program wrote something else there', () => {
    const odd = [box('a', 0, { customData: null }), box('b', 0, { customData: { loopNow: 7 } }), box('c', 0, { customData: { loopNow: { task: '../agents' } } })]
    for (const { id } of odd) expect(taskOfChosen(odd, { [id]: true })).toBeNull()
  })
})

describe('the task at a place', () => {
  it('is that of the card there, the upper one of two', () => {
    expect(taskAt(elements, { x: 95, y: 45 })).toBe(task)
    expect(taskAt([...elements, box('upper', 50, of(other))], { x: 95, y: 45 })).toBe(other)
  })

  it('is none beside the cards, on a note and where a card was deleted', () => {
    for (const x of [150, 450, 650]) expect(taskAt(elements, { x, y: 20 })).toBeNull()
    expect(taskAt(elements, { x: 50, y: 51 })).toBeNull()
  })
})
