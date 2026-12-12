import type { Schemas } from '@/api/client'

// Model call figures for tests: none kept, or one reply's calls with the conversation's totals.
export function emptyCallStats(): Schemas['CallStats'] {
  return { runId: null, calls: [], reportedCalls: null, lastContextCall: null, compaction: null, totals: { replies: 0, calls: 0, durationMs: null, context: null, cacheRead: null } }
}

export const callAt = (ms: number) => new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + ms).toISOString()

// The person's reference: 421 tokens out at 152.7 tok/s, first output after 10.87 s, 17,052 of the context; sent with the
// test Agent's model (makeAgent).
export function makeCall(overrides: Partial<Schemas['ModelCallStat']> = {}): Schemas['ModelCallStat'] {
  return { seq: 1, provider: 'anthropic', modelId: 'claude-sonnet-5-5', startedAt: callAt(0), firstTokenAt: callAt(10_870), endedAt: callAt(13_627), input: 17_052, cacheRead: 0, cacheWrite: 0, output: 421,
    context: 17_052, contextWindow: null, ...overrides }
}

// lastContextCall defaults to the reply's latest call that gave its context.
export function makeCallStats(runId: string, calls: Schemas['ModelCallStat'][] = [makeCall()], totals: Partial<Schemas['CallTotals']> = {},
  extra: Partial<Pick<Schemas['CallStats'], 'reportedCalls' | 'lastContextCall' | 'compaction'>> = {}): Schemas['CallStats'] {
  const lastContextCall = [...calls].reverse().find((call) => call.context !== null) ?? null
  return { runId, calls, reportedCalls: null, lastContextCall, compaction: null, totals: { replies: 1, calls: calls.length, durationMs: 13_627, context: 17_052, cacheRead: 0, ...totals }, ...extra }
}
