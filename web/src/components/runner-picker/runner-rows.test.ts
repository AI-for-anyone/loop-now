import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { buildRows, orderProviders, versionNow } from './runner-rows'

const provider = (id: string, overrides: Partial<Schemas['ModelProvider']> = {}): Schemas['ModelProvider'] => ({ id, name: null, runtime: 'pi', modelCount: 2, ...overrides })
const model = (id: string, name = id): Schemas['Model'] => ({ id, name, reasoning: true, contextWindow: 200000, maxTokens: 64000, input: ['text'] })

const anthropic = provider('anthropic'), openrouter = provider('openrouter'), custom = provider('custom-llm', { name: 'Custom LLM' })
const models = new Map([
  ['anthropic', [model('claude-sonnet-4-5', 'Claude Sonnet 4.5'), model('claude-haiku-4-5', 'Claude Haiku 4.5')]],
  ['openrouter', [model('anthropic/claude-sonnet-4.5', 'Anthropic: Claude Sonnet 4.5'), model('openai/gpt-5', 'OpenAI: GPT-5')]],
])
const keys = (rows: ReturnType<typeof buildRows>['rows']) => rows.map((row) => row.key)

describe('runner picker rows', () => {
  it('lists the models of a runtime with one provider without a provider level, filtered by name or id', () => {
    const one = { providers: [anthropic], models, expanded: new Set<string>(), grouped: false, limit: 100 }
    expect(keys(buildRows({ ...one, query: '' }).rows)).toEqual(['m:anthropic/claude-sonnet-4-5', 'm:anthropic/claude-haiku-4-5'])
    expect(keys(buildRows({ ...one, query: 'HAIKU' }).rows)).toEqual(['m:anthropic/claude-haiku-4-5'])
    expect(keys(buildRows({ ...one, query: 'sonnet-4-5' }).rows)).toEqual(['m:anthropic/claude-sonnet-4-5'])
  })

  it('groups models under their providers; only expanded providers show their models', () => {
    const { rows } = buildRows({ providers: [anthropic, openrouter], models, expanded: new Set(['openrouter']), grouped: true, query: '', limit: 100 })
    expect(keys(rows)).toEqual(['p:anthropic', 'p:openrouter', 'm:openrouter/anthropic/claude-sonnet-4.5', 'm:openrouter/openai/gpt-5'])
    expect(rows[0]).toMatchObject({ kind: 'provider', expanded: false })
    expect(rows[1]).toMatchObject({ kind: 'provider', expanded: true })
  })

  it('a search looks through every provider, matching each word against the provider and the model, and leaves out providers without matches', () => {
    const search = (query: string) => keys(buildRows({ providers: [anthropic, openrouter, custom], models, expanded: new Set(), grouped: true, query, limit: 100 }).rows)
    expect(search('sonnet')).toEqual(['p:anthropic', 'm:anthropic/claude-sonnet-4-5', 'p:openrouter', 'm:openrouter/anthropic/claude-sonnet-4.5'])
    expect(search('openrouter sonnet')).toEqual(['p:openrouter', 'm:openrouter/anthropic/claude-sonnet-4.5'])
    // A provider whose models are not read yet still shows when its own name matches.
    expect(search('custom')).toEqual(['p:custom-llm'])
    expect(search('nothing-like-this')).toEqual([])
  })

  it('while searching, a provider row says how many of its models were found', () => {
    const { rows } = buildRows({ providers: [anthropic, openrouter], models, expanded: new Set(), grouped: true, query: 'sonnet', limit: 100 })
    expect(rows.filter((row) => row.kind === 'provider').map((row) => row.kind === 'provider' && row.matched)).toEqual([1, 1])
    expect(buildRows({ providers: [anthropic], models, expanded: new Set(), grouped: true, query: '', limit: 100 }).rows[0]).toMatchObject({ matched: null })
  })

  it('shows at most the limit of models and says how many more match', () => {
    const result = buildRows({ providers: [anthropic, openrouter], models, expanded: new Set(), grouped: true, query: 'a', limit: 3 })
    expect(keys(result.rows)).toEqual(['p:anthropic', 'm:anthropic/claude-sonnet-4-5', 'm:anthropic/claude-haiku-4-5', 'p:openrouter', 'm:openrouter/anthropic/claude-sonnet-4.5'])
    expect(result.hidden).toBe(1)
  })

  describe('a list with names that follow the newest version', () => {
    const latest = (id: string, name: string, now: Schemas['ModelVersion'] | null): Schemas['Model'] => ({ ...model(id, name), followsLatest: { now } })
    const opus = latest('opus', 'Claude Opus (latest)', { id: 'claude-opus-5-6', name: 'Claude Opus 5.6' })
    const versions = [model('claude-opus-5-6', 'Claude Opus 5.6'), model('claude-opus-5-5', 'Claude Opus 5.5')]
    const claude = provider('claude-code', { runtime: 'claude-code' })
    const sections = (list: Schemas['Model'][], query = '') =>
      buildRows({ providers: [claude], models: new Map([['claude-code', list]]), expanded: new Set(), grouped: false, query, limit: 100 }).rows.map((row) => row.kind === 'model' && [row.model.id, row.section])

    it('is in two groups; a search keeps the group of what it finds, and a version number finds the version that stays', () => {
      expect(sections([opus, ...versions])).toEqual([['opus', 'latest'], ['claude-opus-5-6', 'version'], ['claude-opus-5-5', 'version']])
      for (const query of ['5.5', 'opus 5.5', 'claude-opus-5-5']) expect(sections([opus, ...versions], query)).toEqual([['claude-opus-5-5', 'version']])
      expect(sections([opus, ...versions], '5.6')).toEqual([['claude-opus-5-6', 'version']])
      expect(sections([opus, ...versions], 'latest')).toEqual([['opus', 'latest']])
    })

    it('has no groups when it has only such names (no list from the CLI) or only versions', () => {
      expect(sections([opus])).toEqual([['opus', null]])
      expect(sections(versions)).toEqual([['claude-opus-5-6', null], ['claude-opus-5-5', null]])
    })

    it('says the version a name stands for now without repeating the name', () => {
      expect(versionNow(opus)).toBe('5.6')
      expect(versionNow(latest('opus', 'Claude Opus (latest)', { id: 'x', name: 'Something else' }))).toBe('Something else')
      expect(versionNow(latest('opus', 'Claude Opus (latest)', null))).toBeNull()
      expect(versionNow(versions[0])).toBeNull()
    })
  })

  it('puts the current provider first and keeps the catalog order otherwise', () => {
    const order = orderProviders([anthropic, custom, openrouter, provider('xai')], 'openrouter')
    expect(order.map((p) => p.id)).toEqual(['openrouter', 'anthropic', 'custom-llm', 'xai'])
    expect(orderProviders([anthropic, openrouter], undefined).map((p) => p.id)).toEqual(['anthropic', 'openrouter'])
  })
})
