import { describe, expect, it } from 'vitest'
import { chosenTier, hasFast, keptTier, speedChoices, speedInEffect } from './service-tier'

const sol = { serviceTiers: [{ id: 'priority' as const, description: '2x speed, increased usage' }, { id: 'ultrafast' as const, description: null }], defaultServiceTier: 'priority' as const }
const astra = { serviceTiers: [{ id: 'priority' as const, description: null }], defaultServiceTier: 'default' as const }

describe('the speeds of a model', () => {
  it('lists Standard first, then the faster ones the model has; none for a model without speeds', () => {
    expect(speedChoices(sol)).toEqual(['default', 'priority', 'ultrafast'])
    expect(speedChoices(astra)).toEqual(['default', 'priority'])
    expect(speedChoices({})).toEqual([])
    expect(speedChoices(undefined)).toEqual([])
    expect(hasFast(astra)).toBe(true)
    expect(hasFast({ serviceTiers: [{ id: 'ultrafast', description: null }] })).toBe(false)
  })

  it('with none chosen the speed in effect is the one of the Codex settings; an explicit Standard stays Standard', () => {
    expect(speedInEffect(null, sol)).toBe('priority')
    expect(speedInEffect(undefined, astra)).toBe('default')
    expect(speedInEffect('default', sol)).toBe('default')
    expect(speedInEffect('priority', {})).toBeNull()
  })

  it('a changed model keeps the speed only within its provider and only when it has it', () => {
    expect(keptTier('ultrafast', 'codex-cli', 'codex-cli', astra)).toBeNull()
    expect(keptTier('priority', 'codex-cli', 'codex-cli', astra)).toBe('priority')
    expect(keptTier('default', 'codex-cli', 'codex-cli', astra)).toBe('default')
    expect(keptTier('priority', 'codex-cli', 'openai-codex', {})).toBeNull()
    expect(keptTier('default', 'codex-cli', 'claude-code', {})).toBeNull()
    expect(keptTier('ultrafast', 'openai-codex', 'openai-codex', {})).toBe('ultrafast')
    expect(keptTier(null, 'codex-cli', 'codex-cli', sol)).toBeNull()
  })

  it('an explicit Standard counts as none chosen on Pi only', () => {
    expect(chosenTier({ model: { provider: 'openai-codex', modelId: 'a' }, serviceTier: 'default' })).toBeNull()
    expect(chosenTier({ model: { provider: 'codex-cli', modelId: 'a' }, serviceTier: 'default' })).toBe('default')
    expect(chosenTier({ model: { provider: 'codex-cli', modelId: 'a' } })).toBeNull()
  })
})
