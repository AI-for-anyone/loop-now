import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { callBefore, callFigures, contextLevel, latestCall, percent, perSecond, seconds, tokens, type ModelWindow } from './call-stats'

type Call = Schemas['ModelCallStat']
const at = (ms: number) => new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + ms).toISOString()
const call = (over: Partial<Call>): Call => ({
  seq: 1, provider: 'pi', modelId: 'big', startedAt: at(0), firstTokenAt: at(10_870), endedAt: at(13_627), input: 17_052, cacheRead: 0, cacheWrite: 0, output: 421,
  context: 17_052, contextWindow: null, ...over,
})
const stats = (calls: Call[], totals: Partial<Schemas['CallTotals']> = {}, extra: Partial<Schemas['CallStats']> = {}): Schemas['CallStats'] => ({
  runId: '01a254fa-0000-7000-8000-000000000001', calls, reportedCalls: null, lastContextCall: null, compaction: null,
  totals: { replies: 1, calls: calls.length, durationMs: 13_627, context: 17_052, cacheRead: 0, ...totals }, ...extra,
})
// The model list: pi/big has a 512k window, pi/small a 32k one.
const windows: ModelWindow = (provider, modelId) => (provider !== 'pi' ? undefined : modelId === 'big' ? 512_000 : modelId === 'small' ? 32_000 : undefined)

describe('call figures', () => {
  // The person's reference: 421 tokens out, first output at 10.9 s, 13.63 s in all, 17,052 of a 512k window.
  it('works out speed, time to first output and context as by hand', () => {
    const f = callFigures(stats([call({})]), true, windows)
    expect(f.speed).toBeCloseTo(421 / 2.757, 6) // 152.7 t/s
    expect(f.endToEnd).toBeCloseTo(421 / 13.627, 6) // 30.9 t/s
    expect(f.firstTokenMs).toBe(10_870)
    expect(f.durationMs).toBe(13_627)
    expect(f.callShare).toBeCloseTo(17_052 / 512_000, 9) // 3%
    expect(f.callLeft).toBe(512_000 - 17_052)
    expect([f.share, f.left, f.contextFromEarlier]).toEqual([f.callShare, f.callLeft, false])
    expect(f.fresh).toBe(17_052)
    expect(f.callCacheHit).toBe(0)
    expect(f.totalCacheHit).toBe(0)
    expect([perSecond(f.speed!), seconds(f.firstTokenMs!), tokens(f.callContext!), tokens(f.callWindow!), percent(f.callShare!), String(f.output)]).toEqual(['153', '10.9s', '17k', '512k', '3%', '421'])
  })

  it('takes the window the CLI states, else the model list’s for the model the call used', () => {
    expect(callFigures(stats([call({ contextWindow: 200_000 })]), true, windows).callWindow).toBe(200_000)
    // A call sent with the small model keeps its 32k window whatever the Agent runs now.
    expect(callFigures(stats([call({ modelId: 'small', context: 17_000 })]), true, windows).callWindow).toBe(32_000)
    const none = callFigures(stats([call({ modelId: 'unknown' })]), true, windows)
    expect([none.callWindow, none.callShare, none.callLeft, none.window]).toEqual([null, null, null, null])
    expect(callFigures(stats([call({ provider: null, modelId: null })]), true, windows).callWindow).toBeNull()
  })

  it('leaves out what the CLI did not give', () => {
    // An ACP call: context and window only.
    const f = callFigures(stats([call({ input: null, cacheRead: null, cacheWrite: null, output: null, context: 12_000, contextWindow: 1_048_576 })], { context: null, cacheRead: null }), true)
    expect([f.speed, f.endToEnd, f.output, f.cacheRead, f.fresh, f.callCacheHit, f.totalCacheHit]).toEqual([null, null, null, null, null, null, null])
    expect(f.callShare).toBeCloseTo(12_000 / 1_048_576, 9)
    // A call the CLI began by itself: no start.
    const self = callFigures(stats([call({ startedAt: null })]), true)
    expect([self.firstTokenMs, self.endToEnd, self.durationMs]).toEqual([null, null, null])
    expect(self.speed).not.toBeNull()
  })

  it('shows the reply’s latest call, still writing or ended', () => {
    const ended = call({ seq: 1 })
    const going = call({ seq: 2, endedAt: null, output: null })
    expect(latestCall([ended, going])?.seq).toBe(2)
    const f = callFigures(stats([ended, going]), false)
    expect([f.call?.seq, f.open, f.speed, f.output, f.firstTokenMs]).toEqual([2, true, null, null, 10_870])
    const done = callFigures(stats([ended, going]), true)
    expect([done.open, done.replyEnded]).toEqual([false, true])
    expect(callFigures(undefined, false).call).toBeNull()
  })

  // Verify's case: the first call read 900 of 1,000 from the cache, the second gave input 999 and output 23 only.
  it('keeps the latest call’s own figures apart from an earlier call’s context', () => {
    const earlier = call({ seq: 1, input: 100, cacheRead: 900, cacheWrite: 0, context: 1_000, output: 20 })
    const partial = call({ seq: 2, input: 999, cacheRead: null, cacheWrite: null, context: null, output: 23 })
    const f = callFigures(stats([earlier, partial], { context: 1_000, cacheRead: 900 }, { lastContextCall: earlier }), true, windows)
    expect([f.call?.seq, f.output]).toEqual([2, 23])
    expect([f.callContext, f.callShare, f.callLeft, f.callCacheHit]).toEqual([null, null, null, null])
    expect(f.totalCacheHit).toBeCloseTo(0.9, 9)
    expect([f.context, f.cacheRead, f.fresh, f.contextFromEarlier]).toEqual([1_000, 900, 100, true])
  })

  it('takes the context from the conversation’s latest call that gave one while this reply has none', () => {
    const earlier = call({ seq: 3, context: 200_000, cacheRead: 150_000, contextWindow: 1_000_000 })
    const f = callFigures(stats([], {}, { reportedCalls: 3, lastContextCall: earlier }), false, windows)
    expect([f.call, f.speed, f.output, f.reportedCalls, f.callContext]).toEqual([null, null, null, 3, null])
    expect([f.context, f.window, f.cacheRead, f.fresh, f.contextFromEarlier]).toEqual([200_000, 1_000_000, 150_000, 50_000, true])
    expect(f.share).toBeCloseTo(0.2, 9)
  })

  // The person said /compact had no effect: the ring kept the call before it.
  it('takes the context after a compaction no call has given one since, with the window of the call before it', () => {
    const before = call({ seq: 2, context: 400_000, cacheRead: 390_000 })
    const compaction = { at: at(20_000), reason: 'manual', tokensBefore: 400_000, tokensAfter: 30_000 }
    const f = callFigures(stats([before], {}, { lastContextCall: before, compaction }), true, windows)
    expect([f.context, f.window, f.left, f.cacheRead, f.fresh]).toEqual([30_000, 512_000, 482_000, null, null])
    expect([f.contextFromEarlier, f.contextAfterCompaction, f.callBeforeCompaction, f.compaction]).toEqual([false, true, true, compaction])
    expect(f.share).toBeCloseTo(30_000 / 512_000, 9)
    expect(contextLevel(f.share)).toBe('calm')
    // The latest call's own figures stay its own, from before the compaction.
    expect([f.callContext, f.callShare]).toEqual([400_000, 400_000 / 512_000])
  })

  it('knows no context after a compaction the CLI gave no figure for (Codex, Antigravity)', () => {
    const before = call({ seq: 2, context: 400_000 })
    const f = callFigures(stats([before], {}, { lastContextCall: before, compaction: { at: at(20_000), reason: 'auto', tokensBefore: null, tokensAfter: null } }), true, windows)
    expect([f.context, f.share, f.left, f.contextAfterCompaction, f.contextFromEarlier, f.callBeforeCompaction]).toEqual([null, null, null, false, false, true])
    expect(f.compaction).not.toBeNull()
  })

  // Verify's case: a reply whose CLI gave no context, then /compact giving the first figure of the session.
  it('takes the first context from a compaction, with the window of the latest call’s model', () => {
    const hello = call({ seq: 1, input: null, cacheRead: null, cacheWrite: null, context: null, output: null })
    const compaction = { at: at(20_000), reason: 'manual', tokensBefore: 9_000, tokensAfter: 1_200 }
    const f = callFigures(stats([hello], {}, { lastContextCall: null, compaction }), true, windows)
    expect([f.context, f.window, f.left, f.contextAfterCompaction, f.contextFromEarlier, f.callBeforeCompaction]).toEqual([1_200, 512_000, 510_800, true, false, true])
    // No reply at all yet (a resumed session): the context is the figure alone.
    const bare = callFigures({ ...stats([], {}, { compaction }), runId: null }, true, windows)
    expect([bare.hasReply, bare.context, bare.window, bare.share]).toEqual([false, 1_200, null, null])
  })

  it('places a call against a compaction by its first output, else its end, to the microsecond', () => {
    const compaction = { at: '2026-12-08T10:23:38.181016Z', reason: 'auto', tokensBefore: null, tokensAfter: null }
    expect(callBefore(call({ firstTokenAt: '2026-12-08T10:23:38.181015Z' }), compaction)).toBe(true)
    expect(callBefore(call({ firstTokenAt: '2026-12-08T10:23:38.181016Z' }), compaction)).toBe(false)
    // The next call started before the compaction (the tool result it follows) but gave its output after it.
    expect(callBefore(call({ startedAt: '2026-12-08T10:23:37Z', firstTokenAt: '2026-12-08T10:23:39Z', endedAt: null }), compaction)).toBe(false)
    expect(callBefore(call({ firstTokenAt: null, endedAt: '2026-12-08T10:23:38Z' }), compaction)).toBe(true)
    expect(callBefore(call({ startedAt: null, firstTokenAt: null, endedAt: null }), compaction)).toBe(true)
    // Codex's next call after it, with no context yet: the ring keeps the compaction, the tiles are that call's own.
    const before = call({ seq: 1, context: 400_000, firstTokenAt: '2026-12-08T10:23:30Z' })
    const next = call({ seq: 2, context: null, firstTokenAt: '2026-12-08T10:23:40Z', endedAt: null, output: null })
    const f = callFigures(stats([before, next], {}, { lastContextCall: before, compaction }), false, windows)
    expect([f.call?.seq, f.callBeforeCompaction, f.context]).toEqual([2, false, null])
  })

  it('keeps the microseconds of the times: a call shorter than a millisecond still has a speed', () => {
    const quick = call({ startedAt: '2026-12-08T10:23:38.18077Z', firstTokenAt: '2026-12-08T10:23:38.181015Z', endedAt: '2026-12-08T10:23:38.181874Z', output: 20 })
    const f = callFigures(stats([quick]), true)
    expect(f.speed).toBeCloseTo(20 / 0.000859, 3)
    expect(f.firstTokenMs).toBeCloseTo(0.245, 6)
  })

  it('sums the conversation’s cache hit', () => {
    const f = callFigures(stats([call({ cacheRead: 15_000, context: 16_000 })], { context: 40_000, cacheRead: 30_000 }), true)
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
