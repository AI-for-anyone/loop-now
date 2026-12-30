import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AGENT_COLORS, AGENT_KINDS, PROJECT_AVATAR_PALETTES, agentFace, projectAvatarPalette, projectMonogram } from './avatar'

// The locked test dependency has no declarations.
const { load }: { load: (source: string) => unknown } = createRequire(import.meta.url)('js-yaml')

// Agent ids are UUIDv7: a time in milliseconds first, then random bits. The generator is seeded, so that a run repeats.
function agentIds(count: number, msApart: number, seed = 1): string[] {
  let state = seed
  const random = () => {
    state = (state + 0x6d2b79f5) | 0
    let x = Math.imul(state ^ (state >>> 15), 1 | state)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return (x ^ (x >>> 14)) >>> 0
  }
  return Array.from({ length: count }, (_, i) => {
    const time = (0x019a_0000_0000 + i * msApart).toString(16).padStart(12, '0')
    const tail = [random(), random(), random()].map((n) => n.toString(16).padStart(8, '0')).join('')
    return `${time.slice(0, 8)}-${time.slice(8)}-7${tail.slice(0, 3)}-${'89ab'[random() % 4]}${tail.slice(3, 6)}-${tail.slice(6, 18)}`
  })
}

const count = <T,>(values: T[]) => values.reduce((sum, value) => sum.set(value, (sum.get(value) ?? 0) + 1), new Map<T, number>())

describe('agentFace', () => {
  it('an Agent keeps its character: these ids must never change theirs', () => {
    expect(agentFace('01a1334c-040e-73f3-8279-907bd401f2bf')).toEqual({ kind: 'cat', color: 'blue' })
    expect(agentFace('01a215dc-cbbb-7718-bcb8-35b9fd609081')).toEqual({ kind: 'alien', color: 'mint' })
    expect(agentFace('01a217fd-cb54-707d-a266-e9fec3ea5b9f')).toEqual({ kind: 'mushroom', color: 'pink' })
  })

  it.each([
    ['made over months', 3_600_000],
    ['made in one second', 1],
  ])('spreads 1,000 ids %s: no kind and no color more than twice its fair share', (_, msApart) => {
    const faces = agentIds(1000, msApart).map(agentFace)
    const kinds = count(faces.map((face) => face.kind))
    const colors = count(faces.map((face) => face.color))
    expect(kinds.size).toBe(AGENT_KINDS.length)
    expect(colors.size).toBe(AGENT_COLORS.length)
    expect(Math.max(...kinds.values())).toBeLessThanOrEqual((2 * 1000) / AGENT_KINDS.length)
    expect(Math.max(...colors.values())).toBeLessThanOrEqual((2 * 1000) / AGENT_COLORS.length)
  })

  it('the API takes the same kinds and colors', () => {
    const contract = load(readFileSync(resolve(process.cwd(), '../api/openapi.yaml'), 'utf8'))
    expect(contract).toHaveProperty('components.schemas.AgentFace.properties.kind.enum', [...AGENT_KINDS])
    expect(contract).toHaveProperty('components.schemas.AgentFace.properties.color.enum', [...AGENT_COLORS])
  })

  it('every kind comes in every color', () => {
    const faces = agentIds(5000, 1000).map(agentFace)
    expect(new Set(faces.map((face) => `${face.kind} ${face.color}`)).size).toBe(AGENT_KINDS.length * AGENT_COLORS.length)
  })
})

describe('project marks', () => {
  it('computes clean project monograms and distinct per-project palettes', () => {
    expect(projectMonogram('loop-now')).toBe('LN')
    expect(projectMonogram('docs_site')).toBe('DS')
    expect(projectMonogram('modelAccess')).toBe('MA')
    expect(projectMonogram('backend')).toBe('BA')
    const seen = new Set(Array.from({ length: 128 }, (_, i) => projectAvatarPalette(`project-${i}`).name))
    expect(seen.size).toBe(PROJECT_AVATAR_PALETTES.length)
  })
})
