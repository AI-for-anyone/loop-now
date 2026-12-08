import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { callFigures, contextLevel, latestCall, percent, perSecond, seconds, tokens } from './call-stats'

type Call = Schemas['ModelCallStat']
const at = (ms: number) => new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + ms).toISOString()
const call = (over: Partial<Call>): Call => ({
  seq: 1, startedAt: at(0), firstTokenAt: at(10_870), endedAt: at(13_627), input: 17_052, cacheRead: 0, cacheWrite: 0, output: 421,
  context: 17_052, contextWindow: null, ...over,
})
const stats = (calls: Call[], totals: Partial<Schemas['CallTotals']> = {}): Schemas['CallStats'] => ({
  runId: '01a254fa-0000-7000-8000-000000000001', calls, totals: { replies: 1, calls: calls.length, durationMs: 13_627, context: 17_052, cacheRead: 0, ...totals },
})

describe('call figures', () => {
  // The person's reference: 421 tokens out, first output at 10.9 s, 13.63 s in all, 17,052 of a 512k window.
  it('works out speed, time to first output and context as by hand', () => {
    const f = callFigures(stats([call({})]), true, 512_000)
    expect(f.speed).toBeCloseTo(421 / 2.757, 6) // 152.7 t/s
    expect(f.endToEnd).toBeCloseTo(421 / 13.627, 6) // 30.9 t/s
    expect(f.firstTokenMs).toBe(10_870)
    expect(f.durationMs).toBe(13_627)
    expect(f.share).toBeCloseTo(17_052 / 512_000, 9) // 3%
    expect(f.left).toBe(512_000 - 17_052)
    expect(f.fresh).toBe(17_052)
    expect(f.callCacheHit).toBe(0)
    expect(f.totalCacheHit).toBe(0)
    expect([perSecond(f.speed!), seconds(f.firstTokenMs!), tokens(f.context!), tokens(f.window!), percent(f.share!), String(f.output)]).toEqual(['153', '10.9s', '17k', '512k', '3%', '421'])
  })

  it('takes the window the CLI states over the model list, and none when neither gives one', () => {
    expect(callFigures(stats([call({ contextWindow: 200_000 })]), true, 512_000).window).toBe(200_000)
    const none = callFigures(stats([call({})]), true, null)
    expect([none.window, none.share, none.left]).toEqual([null, null, null])
  })

  it('leaves out what the CLI did not give', () => {
    // An ACP call: context and window only.
    const f = callFigures(stats([call({ input: null, cacheRead: null, cacheWrite: null, output: null, context: 12_000, contextWindow: 1_048_576 })], { context: null, cacheRead: null }), true, null)
    expect([f.speed, f.endToEnd, f.output, f.cacheRead, f.fresh, f.callCacheHit, f.totalCacheHit]).toEqual([null, null, null, null, null, null, null])
    expect(f.share).toBeCloseTo(12_000 / 1_048_576, 9)
    // A call the CLI began by itself: no start.
    const self = callFigures(stats([call({ startedAt: null })]), true, null)
    expect([self.firstTokenMs, self.endToEnd, self.durationMs]).toEqual([null, null, null])
    expect(self.speed).not.toBeNull()
  })

  it('shows the latest call that ended, else the one still giving output', () => {
    const ended = call({ seq: 1 })
    const going = call({ seq: 2, endedAt: null, output: null })
    expect(latestCall([ended, going])?.seq).toBe(1)
    expect(latestCall([going])?.seq).toBe(2)
    const f = callFigures(stats([going]), false, null)
    expect(f.open).toBe(true)
    expect(f.speed).toBeNull()
    expect(f.firstTokenMs).toBe(10_870)
    expect(callFigures(stats([going]), true, null).open).toBe(false) // the reply ended: it never will
    expect(callFigures(undefined, false, null).call).toBeNull()
  })

  it('sums the conversation’s cache hit', () => {
    const f = callFigures(stats([call({ cacheRead: 15_000, context: 16_000 })], { context: 40_000, cacheRead: 30_000 }), true, null)
    expect(f.callCacheHit).toBeCloseTo(15_000 / 16_000, 9)
    expect(f.totalCacheHit).toBeCloseTo(0.75, 9)
    expect(f.fresh).toBe(1_000)
  })

  it('turns to a warning past 80% and danger past 95%', () => {
    expect([0.5, 0.8, 0.85, 0.95, 0.97, null].map(contextLevel)).toEqual(['calm', 'calm', 'warning', 'warning', 'danger', 'calm'])
  })

  it('writes numbers short', () => {
    expect([999, 1500, 17_052, 512_000, 1_000_000, 1_048_576, 2_500_000, 12_400_000].map(tokens)).toEqual(['999', '1.5k', '17k', '512k', '1M', '1.05M', '2.5M', '12M'])
    expect([850, 10_870, 13_627, 65_000].map((v) => seconds(v))).toEqual(['850ms', '10.9s', '13.6s', '1m05s'])
    expect(seconds(13_627, 2)).toBe('13.63s')
    expect([0.03331, 0.004, 1.02].map((v) => percent(v))).toEqual(['3%', '0.4%', '102%'])
    expect([152.7, 30.894].map(perSecond)).toEqual(['153', '30.9'])
  })
})
