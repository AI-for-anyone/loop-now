import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AGENT_COLORS, AGENT_KINDS, agentFace } from '@/lib/avatar'
import { AgentAvatar, type AgentAvatarSize, type AgentMood } from './AgentAvatar'

const ID = '01a1334c-040e-73f3-8279-907bd401f2bf'
const MOODS: AgentMood[] = ['idle', 'busy', 'happy', 'wait', 'sleep']
// One id of every kind, and one of every color.
const ids = Array.from({ length: 2000 }, (_, i) => `agent-${i}`)
const ofKind = AGENT_KINDS.map((kind) => ids.find((id) => agentFace(id).kind === kind)!)
const ofColor = AGENT_COLORS.map((color) => ids.find((id) => agentFace(id).color === color)!)

const draw = (props: Partial<Parameters<typeof AgentAvatar>[0]> = {}) => render(<AgentAvatar id={ID} {...props} />).container.firstElementChild as SVGSVGElement

// What is drawn, without the ids that are new for each face.
const drawing = (svg: Element) => svg.innerHTML.replaceAll(svg.querySelector('linearGradient')!.id, 'ID')

// The gradients a face paints with that are not its own.
const foreignPaint = (svg: Element) => {
  const own = new Set(Array.from(svg.querySelectorAll('linearGradient'), (gradient) => gradient.id))
  const used = Array.from(svg.innerHTML.matchAll(/url\(#([^)]+)\)/g), ([, id]) => id)
  expect(used.length).toBeGreaterThan(0)
  return used.filter((id) => !own.has(id))
}

describe('AgentAvatar', () => {
  it('is a square of the size asked for, 32 px without one', () => {
    const sizes: Record<AgentAvatarSize, string> = { xs: 'size-5', sm: 'size-6', md: 'size-8', lg: 'size-10', xl: 'size-16' }
    for (const [size, box] of Object.entries(sizes)) expect(draw({ size: size as AgentAvatarSize })).toHaveClass(box)
    expect(draw()).toHaveClass('size-8')
  })

  it('is decorative: hidden from screen readers in every mood', () => {
    for (const mood of MOODS) expect(draw({ mood })).toHaveAttribute('aria-hidden', 'true')
  })

  it('takes the classes of its place, such as the paleness of a deleted sender', () => {
    expect(draw({ className: 'opacity-50' })).toHaveClass('opacity-50', 'size-8')
  })

  it('draws every kind differently, and the same Agent always the same', () => {
    const drawings = ofKind.map((id) => drawing(draw({ id })).replace(/<defs>.*<\/defs>/, ''))
    expect(new Set(drawings).size).toBe(AGENT_KINDS.length)
    expect(drawing(draw())).toBe(drawing(draw({ size: 'xl' })))
  })

  it('draws every color differently', () => {
    const gradients = ofColor.map((id) => drawing(draw({ id })).match(/<defs>.*<\/defs>/)![0])
    expect(new Set(gradients).size).toBe(AGENT_COLORS.length)
  })

  it.each(AGENT_KINDS.map((kind, i) => [kind, ofKind[i]]))('a %s shows each mood on its face', (_, id) => {
    expect(new Set(MOODS.map((mood) => drawing(draw({ id, mood })))).size).toBe(MOODS.length)
  })

  it('every face paints with its own gradient, so that removing one leaves the others', () => {
    const list = (shown: string[]) => shown.map((id) => <AgentAvatar key={id} id={id} />)
    const { container, rerender } = render(<>{list(ofKind)}</>)
    const faces = Array.from(container.children)
    expect(new Set(faces.map((face) => face.querySelector('linearGradient')!.id)).size).toBe(AGENT_KINDS.length)
    for (const face of faces) expect(foreignPaint(face)).toEqual([])
    rerender(<>{list(ofKind.slice(1))}</>)
    expect(container.children).toHaveLength(AGENT_KINDS.length - 1)
    for (const face of container.children) expect(foreignPaint(face)).toEqual([])
  })
})
