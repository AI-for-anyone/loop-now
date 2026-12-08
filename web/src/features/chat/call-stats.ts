import type { Schemas } from '@/api/client'

type Call = Schemas['ModelCallStat']
type Stats = Schemas['CallStats']

// What the line under the message box and its card say about the model's calls, from what the CLI reported: a figure it
// did not give stays null (shown as —), none is guessed.
export interface CallFigures {
  // The call the line is about: the latest one of the reply that ended, else the one still giving output.
  call: Call | null
  // Whether that call is still giving output (no end yet, and the reply has not ended).
  open: boolean
  // Output tokens per second while it gave output (output / (end − first output)), and over its whole time (output / (end −
  // start)).
  speed: number | null
  endToEnd: number | null
  // Time to its first output, and its whole time, in milliseconds.
  firstTokenMs: number | null
  durationMs: number | null
  // Context used, the window (the CLI's, else the model list's), what is left, and the share used (0–1, may pass 1).
  context: number | null
  window: number | null
  left: number | null
  share: number | null
  // The context read from the cache, and what was new (context − cache reads).
  cacheRead: number | null
  fresh: number | null
  // Cache hit rate of this call and of the conversation (cache reads / context), 0–1.
  callCacheHit: number | null
  totalCacheHit: number | null
  output: number | null
  totals: Stats['totals'] | null
  calls: Call[]
}

const ms = (time: string | null) => (time === null ? null : Date.parse(time))
const span = (from: string | null, to: string | null) => {
  const a = ms(from)
  const b = ms(to)
  return a === null || b === null || Number.isNaN(a) || Number.isNaN(b) ? null : Math.max(0, b - a)
}
const rate = (tokens: number | null, millis: number | null) => (tokens === null || millis === null || millis <= 0 ? null : (tokens * 1000) / millis)
const ratio = (part: number | null, whole: number | null) => (part === null || whole === null || whole <= 0 ? null : part / whole)

// The call the line shows: the reply's latest call that ended; while none has, its latest call.
export function latestCall(calls: readonly Call[]): Call | null {
  for (let i = calls.length - 1; i >= 0; i--) if (calls[i].endedAt !== null) return calls[i]
  return calls.at(-1) ?? null
}

// replyEnded: whether the reply of these calls has ended (a call with no end then never ended). modelWindow: the context
// window the model list gives for the Agent's model, used when the CLI states none.
export function callFigures(stats: Stats | undefined, replyEnded: boolean, modelWindow: number | null | undefined): CallFigures {
  const calls = stats?.calls ?? []
  const call = latestCall(calls)
  const open = call !== null && call.endedAt === null && !replyEnded
  const window = call?.contextWindow ?? (modelWindow && modelWindow > 0 ? modelWindow : null)
  const context = call?.context ?? null
  const cacheRead = call?.cacheRead ?? null
  const totals = stats?.totals ?? null
  return {
    call,
    open,
    speed: call ? rate(call.output, span(call.firstTokenAt, call.endedAt)) : null,
    endToEnd: call ? rate(call.output, span(call.startedAt, call.endedAt)) : null,
    firstTokenMs: call ? span(call.startedAt, call.firstTokenAt) : null,
    durationMs: call ? span(call.startedAt, call.endedAt) : null,
    context,
    window,
    left: context !== null && window !== null ? Math.max(0, window - context) : null,
    share: ratio(context, window),
    cacheRead,
    fresh: context !== null && cacheRead !== null ? Math.max(0, context - cacheRead) : null,
    callCacheHit: ratio(cacheRead, context),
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

// Token counts for the line: 421, 1.5k, 17k, 512k, 1.05M (the same in every language).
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

// Seconds for the line: 850ms, 10.9s (digits: decimals of seconds), 1m05s.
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
