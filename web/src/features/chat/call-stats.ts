import type { Schemas } from '@/api/client'

type Call = Schemas['ModelCallStat']
type Stats = Schemas['CallStats']
type Compaction = Schemas['ContextCompactionStat']

// What the context ring and its card say about the model's calls, from what the CLI reported: a figure it
// did not give stays null (shown as —), none is guessed.
export interface CallFigures {
  // Whether there is a latest reply at all, and whether it has ended (a call of it with no end then never ended).
  hasReply: boolean
  replyEnded: boolean
  // The reply's latest call (still writing, or ended); null when none was kept.
  call: Call | null
  // Whether that call is still giving output (no end yet, and the reply has not ended).
  open: boolean
  // How many calls the reply's runtime said it made; null when it gives no count.
  reportedCalls: number | null
  // Output tokens per second while it gave output (output / (end − first output)), and over its whole time (output / (end −
  // start)).
  speed: number | null
  endToEnd: number | null
  // Time to its first output, and its whole time, in milliseconds.
  firstTokenMs: number | null
  durationMs: number | null
  // The latest call's own context, window (the CLI's, else the model list's for the model it used), what was left and the
  // share used (0–1, may pass 1), and its cache hit rate (cache reads / context); null when it gave none.
  callContext: number | null
  callWindow: number | null
  callLeft: number | null
  callShare: number | null
  callCacheHit: number | null
  // How full the context is now (the ring, the card's current context): the latest call's when it gave one, else the
  // conversation's latest call that did (contextFromEarlier), with its window, what is left, the share, and its cache
  // reads and the new part (context − cache reads). After a compaction no call has given a context since, it is the
  // context after it as the CLI gave it (contextAfterCompaction; no cache split), with the window of the call before it
  // (of the latest call when none has given a context), or unknown when the CLI gave none.
  context: number | null
  window: number | null
  left: number | null
  share: number | null
  cacheRead: number | null
  fresh: number | null
  contextFromEarlier: boolean
  // That compaction (null when none), and whether the context is its after-figure.
  compaction: Compaction | null
  contextAfterCompaction: boolean
  // Whether the latest call came before that compaction: its own figures are from before it.
  callBeforeCompaction: boolean
  // Cache hit rate of the conversation (cache reads / context), 0–1.
  totalCacheHit: number | null
  output: number | null
  totals: Stats['totals'] | null
  calls: Call[]
}

// A time as whole milliseconds since the epoch and the part of a millisecond after them: Date.parse keeps whole
// milliseconds only, and the server gives microseconds, so a call shorter than a millisecond keeps its time. They are
// kept apart because a double holding both loses the microseconds.
function timeParts(time: string): [number, number] {
  const fraction = /\.(\d+)/.exec(time)?.[1]
  return [Date.parse(time), fraction && fraction.length > 3 ? Number(`0.${fraction.slice(3)}`) : 0]
}
const span = (from: string | null, to: string | null) => {
  if (from === null || to === null) return null
  const [a, aPart] = timeParts(from)
  const [b, bPart] = timeParts(to)
  return Number.isNaN(a) || Number.isNaN(b) ? null : Math.max(0, b - a + (bPart - aPart))
}
// When a call was under way, to place it against a compaction: its first output, else its end, else its start (a call's
// start may come before a compaction that ended just before it).
const callMark = (call: Call) => call.firstTokenAt ?? call.endedAt ?? call.startedAt
// Whether a call came before a compaction (a call with no time at all is taken to have), to the microsecond.
export function callBefore(call: Call, compaction: Compaction): boolean {
  const mark = callMark(call)
  if (mark === null) return true
  const [a, aPart] = timeParts(mark)
  const [b, bPart] = timeParts(compaction.at)
  return a !== b ? a < b : aPart < bPart
}
const rate = (tokens: number | null, millis: number | null) => (tokens === null || millis === null || millis <= 0 ? null : (tokens * 1000) / millis)
const ratio = (part: number | null, whole: number | null) => (part === null || whole === null || whole <= 0 ? null : part / whole)

// The call the card shows: the reply's latest call, still writing or ended.
export function latestCall(calls: readonly Call[]): Call | null {
  return calls.at(-1) ?? null
}

// The context window of a call: the one the CLI stated, else the one modelWindow gives for the model the call used.
function windowOf(call: Call | null, modelWindow: ModelWindow | undefined): number | null {
  if (!call) return null
  if (call.contextWindow !== null) return call.contextWindow
  const window = call.provider !== null && call.modelId !== null ? modelWindow?.(call.provider, call.modelId) : null
  return window && window > 0 ? window : null
}

// The model list's context window of a model (provider and model id); null or undefined when it does not know it.
export type ModelWindow = (provider: string, modelId: string) => number | null | undefined

// replyEnded: whether the reply of these calls has ended. modelWindow: the model list's windows, used for a call whose CLI
// states none (by the model that call used, not the Agent's current one).
export function callFigures(stats: Stats | undefined, replyEnded: boolean, modelWindow?: ModelWindow): CallFigures {
  const calls = stats?.calls ?? []
  const call = latestCall(calls)
  const open = call !== null && call.endedAt === null && !replyEnded
  const callContext = call?.context ?? null
  const callWindow = windowOf(call, modelWindow)
  // A compaction after the conversation's latest context figure (or while it has none): that figure is stale, the
  // context is what the CLI said it is after it (the same model's window), or not known yet.
  const compaction = stats?.compaction ?? null
  const contextCall = compaction !== null ? (stats?.lastContextCall ?? call) : callContext !== null ? call : (stats?.lastContextCall ?? null)
  const window = windowOf(contextCall, modelWindow)
  const context = compaction !== null ? compaction.tokensAfter : (contextCall?.context ?? null)
  const cacheRead = compaction !== null ? null : (contextCall?.cacheRead ?? null)
  const totals = stats?.totals ?? null
  return {
    hasReply: stats?.runId != null,
    replyEnded,
    call,
    open,
    reportedCalls: stats?.reportedCalls ?? null,
    speed: call ? rate(call.output, span(call.firstTokenAt, call.endedAt)) : null,
    endToEnd: call ? rate(call.output, span(call.startedAt, call.endedAt)) : null,
    firstTokenMs: call ? span(call.startedAt, call.firstTokenAt) : null,
    durationMs: call ? span(call.startedAt, call.endedAt) : null,
    callContext,
    callWindow,
    callLeft: callContext !== null && callWindow !== null ? Math.max(0, callWindow - callContext) : null,
    callShare: ratio(callContext, callWindow),
    callCacheHit: ratio(call?.cacheRead ?? null, callContext),
    context,
    window,
    left: context !== null && window !== null ? Math.max(0, window - context) : null,
    share: ratio(context, window),
    cacheRead,
    fresh: context !== null && cacheRead !== null ? Math.max(0, context - cacheRead) : null,
    contextFromEarlier: compaction === null && contextCall !== null && contextCall !== call,
    compaction,
    contextAfterCompaction: compaction !== null && context !== null,
    callBeforeCompaction: compaction !== null && call !== null && callBefore(call, compaction),
    totalCacheHit: totals ? ratio(totals.cacheRead, totals.context) : null,
    output: call?.output ?? null,
    totals,
    calls,
  }
}

// How full the context is: calm below 80%, a warning above, danger above 95%.
export type ContextLevel = 'calm' | 'warning' | 'danger'
export function contextLevel(share: number | null): ContextLevel {
  if (share === null || share <= 0.8) return 'calm'
  return share <= 0.95 ? 'warning' : 'danger'
}

// Per call in the details table: speed and time to first output.
export function callRow(call: Call) {
  return {
    speed: rate(call.output, span(call.firstTokenAt, call.endedAt)),
    firstTokenMs: span(call.startedAt, call.firstTokenAt),
    durationMs: span(call.startedAt, call.endedAt),
  }
}

// Token counts: 421, 1.5k, 17k, 512k, 1.05M (the same in every language).
export function tokens(value: number): string {
  if (value < 1000) return String(Math.round(value))
  if (value < 1_000_000) {
    const k = value / 1000
    return `${k < 10 ? trim(k.toFixed(1)) : Math.round(k)}k`
  }
  const m = value / 1_000_000
  return `${m < 10 ? trim(m.toFixed(2)) : Math.round(m)}M`
}
const trim = (s: string) => s.replace(/\.?0+$/, '')

// Seconds: 850ms, 10.9s (digits: decimals of seconds), 1m05s.
export function seconds(millis: number, digits = 1): string {
  if (millis < 1000) return `${Math.round(millis)}ms`
  if (millis < 60_000) return `${(millis / 1000).toFixed(digits)}s`
  const total = Math.round(millis / 1000)
  return `${Math.floor(total / 60)}m${String(total % 60).padStart(2, '0')}s`
}

// A share as a percentage: 3%, 0.4% below 1%, 100%+ past the window.
export function percent(share: number, digits = 0): string {
  const value = share * 100
  if (digits === 0 && value > 0 && value < 1) return `${value.toFixed(1)}%`
  return `${value.toFixed(digits)}%`
}

// Tokens per second: 153, 30.9 below 100.
export function perSecond(value: number): string {
  return value < 100 ? value.toFixed(1) : String(Math.round(value))
}
