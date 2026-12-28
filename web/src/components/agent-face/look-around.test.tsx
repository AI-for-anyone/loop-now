import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentAvatar } from '@/components/AgentAvatar'
import { FakeIntersectionObserver } from '@/test/intersection-observer'
import { ROUND_MS } from './look-around'

const faces = (container: Element) => Array.from(container.querySelectorAll('svg'))
const eyes = (face: Element) => face.querySelector('[data-eyes]')?.getAttribute('transform') ?? null
const show = (face: Element, visible = true) => act(() => FakeIntersectionObserver.trigger(face, visible))
// Where the eyes of a face look during one whole round.
function round(face: Element): Set<string | null> {
  const seen = new Set([eyes(face)])
  for (let ms = 0; ms < ROUND_MS; ms += 100) {
    vi.advanceTimersByTime(100)
    seen.add(eyes(face))
  }
  return seen
}

let reduced = false
let onReduced: (() => void) | undefined
let hidden = false
const setHidden = (value: boolean) => {
  hidden = value
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  reduced = false
  hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (media) => ({ media, get matches() { return reduced }, addEventListener: (_: string, listener: () => void) => { onReduced = listener }, removeEventListener: () => { onReduced = undefined } }) as unknown as MediaQueryList,
  )
})
afterEach(() => void vi.useRealTimers())

describe('the eyes of an Agent at work', () => {
  it('look around while the face is on screen', () => {
    const [face] = faces(render(<AgentAvatar id="a" mood="busy" />).container)
    show(face)
    expect(round(face).size).toBe(3)
  })

  it('stay still off screen, and stop when the face leaves it', () => {
    const [face] = faces(render(<AgentAvatar id="a" mood="busy" />).container)
    expect(round(face).size).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
    show(face)
    show(face, false)
    expect(round(face).size).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('of no other mood move', () => {
    const { container } = render(<>{(['idle', 'happy', 'wait', 'sleep'] as const).map((mood) => <AgentAvatar key={mood} id="a" mood={mood} />)}</>)
    expect(FakeIntersectionObserver.instances).toHaveLength(0)
    for (const face of faces(container)) expect(round(face).size).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('look elsewhere than those of a resting Agent, also without any movement', () => {
    const { container } = render(<><AgentAvatar id="a" mood="busy" /><AgentAvatar id="a" /></>)
    const [busy, idle] = faces(container)
    expect(eyes(busy)).not.toBeNull()
    expect(eyes(idle)).toBeNull()
  })

  it('share one clock, and do not all look the same way', () => {
    const { container } = render(<>{Array.from({ length: 20 }, (_, i) => <AgentAvatar key={i} id={`agent-${i}`} mood="busy" />)}</>)
    for (const face of faces(container)) show(face)
    expect(vi.getTimerCount()).toBe(1)
    // The page is drawn again only when the clock ticks: four times in a round, however many faces there are.
    const ticks = vi.spyOn(globalThis, 'setTimeout')
    vi.advanceTimersByTime(ROUND_MS)
    expect(ticks).toHaveBeenCalledTimes(4)
    expect(new Set(faces(container).map(eyes)).size).toBeGreaterThan(1)
  })

  it('rest while the window is hidden and go on when it is back', () => {
    const [face] = faces(render(<AgentAvatar id="a" mood="busy" />).container)
    show(face)
    setHidden(true)
    expect(vi.getTimerCount()).toBe(0)
    setHidden(false)
    expect(round(face).size).toBe(3)
  })

  it('do not move for someone who asked for less motion, also when they ask while it runs', () => {
    reduced = true
    const [face] = faces(render(<AgentAvatar id="a" mood="busy" />).container)
    show(face)
    expect(round(face).size).toBe(1)
    reduced = false
    onReduced!()
    expect(round(face).size).toBe(3)
    reduced = true
    onReduced!()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stop when the work ends, and the face rests again', () => {
    const { container, rerender } = render(<AgentAvatar id="a" mood="busy" />)
    show(faces(container)[0])
    vi.advanceTimersByTime(ROUND_MS / 2)
    rerender(<AgentAvatar id="a" />)
    expect(eyes(faces(container)[0])).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leave nothing behind when the last face goes', () => {
    const { container, unmount } = render(<><AgentAvatar id="a" mood="busy" /><AgentAvatar id="b" mood="busy" /></>)
    for (const face of faces(container)) show(face)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(FakeIntersectionObserver.instances.at(-1)!.targets.size).toBe(0)
    expect(onReduced).toBeUndefined()
  })
})
