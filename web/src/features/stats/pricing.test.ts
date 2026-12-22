import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { estimateCost } from './pricing'

function makeTokens(
  byModel: Schemas['StatsTokens']['byModel'],
  ratios: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number } = { input: 1 },
): Schemas['StatsTokens'] {
  const input = ratios.input ?? 0
  const output = ratios.output ?? 0
  const cacheRead = ratios.cacheRead ?? 0
  const cacheWrite = ratios.cacheWrite ?? 0
  const total = byModel.reduce((sum, row) => sum + row.total, 0)
  return {
    totals: { input, output, cacheRead, cacheWrite, total },
    cacheHitRate: null,
    byModel,
    series: [],
  }
}

describe('estimateCost', () => {
  it('prices newly added models across Claude, OpenAI, Gemini, DeepSeek, and xAI', () => {
    // 1M tokens each with pure input, pure output, pure cacheRead, pure cacheWrite checks every column.
    const cases: { model: string; input: number; output: number; cacheRead: number; cacheWrite: number }[] = [
      { model: 'claude-fable-5-2', input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
      { model: 'claude-opus-5-6', input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
      { model: 'claude-sonnet-5-6', input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
      { model: 'gpt-6.3-astra', input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
      { model: 'gpt-6.2-astra', input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
      { model: 'gpt-6.2-sol', input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
      { model: 'gpt-5.4-nano', input: 0.2, output: 1.25, cacheRead: 0.02, cacheWrite: 0.2 },
      { model: 'gemini-4-carbon', input: 4, output: 20, cacheRead: 0.2, cacheWrite: 4 },
      { model: 'gemini-4-neon', input: 3, output: 15, cacheRead: 0.15, cacheWrite: 3 },
      { model: 'gemini-4-hydrogen', input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 1.5 },
      { model: 'gemini-3.8-flash', input: 1.5, output: 7.5, cacheRead: 0.15, cacheWrite: 1.5 },
      { model: 'gemini-3.6-flash', input: 1.5, output: 7.5, cacheRead: 0.15, cacheWrite: 1.5 },
      { model: 'gemini-3.5-flash-lite', input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0.3 },
      { model: 'gemini-3.1-pro-preview', input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2 },
      { model: 'gemini-3.1-flash-lite', input: 0.25, output: 1.5, cacheRead: 0.025, cacheWrite: 0.25 },
      { model: 'gemini-3-flash-preview', input: 0.5, output: 3, cacheRead: 0.05, cacheWrite: 0.5 },
      { model: 'deepseek-v4.1-flash', input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0.15 },
      { model: 'deepseek-flash', input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0.15 },
      { model: 'deepseek-v4-flash', input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0.15 },
      { model: 'deepseek-v4-pro', input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0.66 },
      { model: 'grok-4.7', input: 2, output: 6, cacheRead: 0.5, cacheWrite: 2 },
      { model: 'grok-4.6', input: 2, output: 6, cacheRead: 0.5, cacheWrite: 2 },
      { model: 'grok-4.5', input: 2, output: 6, cacheRead: 0.3, cacheWrite: 2 },
      { model: 'grok-4.3', input: 1.25, output: 2.5, cacheRead: 0.2, cacheWrite: 1.25 },
    ]

    for (const c of cases) {
      const row = [{ provider: 'test', model: c.model, total: 1_000_000 }]
      const inputCost = estimateCost(makeTokens(row, { input: 1 }))
      const outputCost = estimateCost(makeTokens(row, { output: 1 }))
      const cacheReadCost = estimateCost(makeTokens(row, { cacheRead: 1 }))
      const cacheWriteCost = estimateCost(makeTokens(row, { cacheWrite: 1 }))

      expect(inputCost.priced, `${c.model} priced`).toBe(true)
      expect(inputCost.unpriced, `${c.model} unpriced`).toEqual([])
      expect(inputCost.usd, `${c.model} input`).toBeCloseTo(c.input, 6)
      expect(outputCost.usd, `${c.model} output`).toBeCloseTo(c.output, 6)
      expect(cacheReadCost.usd, `${c.model} cacheRead`).toBeCloseTo(c.cacheRead, 6)
      expect(cacheWriteCost.usd, `${c.model} cacheWrite`).toBeCloseTo(c.cacheWrite, 6)
    }
  })

  it('uses the corrected rates for claude-sonnet-5-5 and gpt-5.6-sol', () => {
    const sonnetCacheRead = estimateCost(
      makeTokens([{ provider: 'anthropic', model: 'claude-sonnet-5-5', total: 1_000_000 }], { cacheRead: 1 }),
    )
    expect(sonnetCacheRead.usd).toBeCloseTo(0.1, 6)

    const gptRow = [{ provider: 'openai', model: 'gpt-5.6-sol', total: 1_000_000 }]
    expect(estimateCost(makeTokens(gptRow, { input: 1 })).usd).toBeCloseTo(5, 6)
    expect(estimateCost(makeTokens(gptRow, { output: 1 })).usd).toBeCloseTo(30, 6)
    expect(estimateCost(makeTokens(gptRow, { cacheRead: 1 })).usd).toBeCloseTo(0.5, 6)
    expect(estimateCost(makeTokens(gptRow, { cacheWrite: 1 })).usd).toBeCloseTo(6.25, 6)
  })

  it('strips provider prefixes, [1m] context markers, and eight-digit or four-digit date suffixes', () => {
    const tokens = makeTokens(
      [
        { provider: 'openrouter', model: 'openai/gpt-6.3-astra', total: 1_000_000 },
        { provider: 'anthropic', model: 'claude-opus-5-6[1m]', total: 1_000_000 },
        { provider: 'anthropic', model: 'claude-sonnet-4-5-20250929', total: 1_000_000 },
        { provider: 'deepseek', model: 'deepseek-v4.1-flash-1214', total: 1_000_000 },
      ],
      { input: 1 },
    )
    const cost = estimateCost(tokens)
    expect(cost.priced).toBe(true)
    expect(cost.unpriced).toEqual([])
    expect(cost.usd).toBeCloseTo(8 + 4 + 3 + 0.15, 6)
  })

  it('counts usage from every provider row for the same priced model', () => {
    const tokens = makeTokens(
      [
        { provider: 'deepseek', model: 'deepseek-v4.1-flash', total: 1_000_000 },
        { provider: 'openrouter', model: 'deepseek-v4.1-flash', total: 2_000_000 },
      ],
      { input: 1 },
    )
    const cost = estimateCost(tokens)
    expect(cost.priced).toBe(true)
    expect(cost.unpriced).toEqual([])
    expect(cost.usd).toBeCloseTo(0.15 * 3, 6)
  })

  it('lists each unpriced model name once even when multiple providers ran it, and still lists unknown models', () => {
    const tokens = makeTokens(
      [
        { provider: 'provider-a', model: 'mystery-model-1', total: 100_000 },
        { provider: 'provider-b', model: 'mystery-model-1', total: 200_000 },
        { provider: 'provider-a', model: null, total: 50_000 },
        { provider: 'provider-b', model: null, total: 30_000 },
        { provider: 'provider-c', model: 'zero-token-model', total: 0 },
      ],
      { input: 1 },
    )
    const cost = estimateCost(tokens)
    expect(cost.priced).toBe(false)
    expect(cost.usd).toBe(0)
    expect(cost.unpriced).toEqual(['mystery-model-1', ''])
  })
})
