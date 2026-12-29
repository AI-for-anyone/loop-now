import type { Schemas } from '@/api/client'
import { t } from '@/i18n'

export type RuntimeQuota = Schemas['RuntimeQuota']
export type RuntimeQuotaWindow = Schemas['RuntimeQuotaWindow']
export type QuotaLevel = 'ok' | 'low' | 'empty'

export interface QuotaScopeRow {
  scope: string | null
  detail: string | null
  week: RuntimeQuotaWindow | null
  fiveHours: RuntimeQuotaWindow | null
  month: RuntimeQuotaWindow | null
  other: RuntimeQuotaWindow[]
}

// Clamped whole percentage (0-100) for display. What is left of a limit that is almost used up shows as 1%: 0% means used up.
export function formatQuotaPercent(remainingPercent: number): number {
  if (!Number.isFinite(remainingPercent)) return 0
  if (remainingPercent > 0 && remainingPercent < 1) return 1
  return Math.max(0, Math.min(100, Math.round(remainingPercent)))
}

// How long ago figures were read, in words.
export function quotaAge(readAt: string, now: number): string {
  const copy = t.stats.quotas
  const minutes = Math.floor(Math.max(0, now - new Date(readAt).getTime()) / 60_000)
  if (minutes < 1) return copy.ageJustNow
  return minutes < 60 ? copy.ageMinutes(minutes) : copy.ageHours(Math.floor(minutes / 60))
}

// The server asks a CLI again after 5 minutes, so figures much older than that are not current.
const CURRENT_FOR = 10 * 60_000

// The age to show beside figures that must not pass for current ones (the last read failed, or they were read long ago); null when they
// are current or there are none.
export function staleQuotaAge(quota: RuntimeQuota | null | undefined, now: number): string | null {
  if (!quota?.readAt || quota.windows.length === 0) return null
  const old = quota.reason === 'read_failed' || now - new Date(quota.readAt).getTime() > CURRENT_FOR
  return old ? quotaAge(quota.readAt, now) : null
}

// 0% is empty, up to 20% is low, above that is ok. It goes by the whole percentage shown: a figure that reads 20% is low everywhere.
export function quotaLevel(remainingPercent: number): QuotaLevel {
  const shown = formatQuotaPercent(remainingPercent)
  if (shown === 0) return 'empty'
  return shown <= 20 ? 'low' : 'ok'
}

// Primary window shown in the narrow runner rail: overall weekly window first, then the lowest scoped weekly window,
// then any other period (overall first, else lowest).
export function primaryQuotaWindow(quota: RuntimeQuota | null | undefined): RuntimeQuotaWindow | null {
  if (!quota || quota.windows.length === 0) return null
  const weekly = quota.windows.filter((w) => w.period === 'week')
  const pool = weekly.length > 0 ? weekly : quota.windows
  const overall = pool.find((w) => w.scope === null)
  if (overall) return overall
  return pool.reduce((lowest, w) => (w.remainingPercent < lowest.remainingPercent ? w : lowest), pool[0])
}

// Groups windows by scope in the CLI's own order so each scope renders as one row with week and 5-hour columns.
export function groupQuotaScopes(windows: readonly RuntimeQuotaWindow[]): QuotaScopeRow[] {
  const order: Array<string | null> = []
  const byScope = new Map<string, QuotaScopeRow>()
  for (const w of windows) {
    const key = w.scope ?? '__all__'
    let row = byScope.get(key)
    if (!row) {
      order.push(w.scope)
      row = { scope: w.scope, detail: w.detail, week: null, fiveHours: null, month: null, other: [] }
      byScope.set(key, row)
    }
    if (!row.detail && w.detail) row.detail = w.detail
    if (w.period === 'week' && !row.week) row.week = w
    else if (w.period === 'five_hours' && !row.fiveHours) row.fiveHours = w
    else if (w.period === 'month' && !row.month) row.month = w
    else row.other.push(w)
  }
  return order.map((scope) => byScope.get(scope ?? '__all__')!)
}

export interface QuotaFold {
  // The one figure a CLI always shows.
  head: RuntimeQuotaWindow
  // Everything else it says, by scope: the head's own first, then in the CLI's order. The head's scope is there without windows when only its detail is left to say.
  folded: Array<{ scope: string | null; detail: string | null; windows: RuntimeQuotaWindow[] }>
}

const HEAD_PERIODS = ['week', 'month', 'other', 'five_hours'] as const

// What a CLI shows at first, and what is folded below it. The head is the week; without one the month, another period, then the five hours.
// Within a period the limit that covers everything comes first, else the first one the CLI gives.
export function foldQuota(windows: readonly RuntimeQuotaWindow[]): QuotaFold | null {
  const period = HEAD_PERIODS.find((p) => windows.some((w) => w.period === p))
  const candidates = windows.filter((w) => w.period === period)
  const head = candidates.find((w) => w.scope === null) ?? candidates[0]
  if (!head) return null
  const folded = groupQuotaScopes(windows)
    .map((row) => ({
      scope: row.scope,
      detail: row.detail,
      windows: [row.week, row.month, ...row.other, row.fiveHours].filter((w) => w !== null && w !== head) as RuntimeQuotaWindow[],
    }))
    .filter((row) => row.windows.length > 0 || row.detail)
    .sort((a, b) => Number(b.scope === head.scope) - Number(a.scope === head.scope))
  return { head, folded }
}

// Installed CLIs only: a CLI that is not installed (not_found) is left out.
export function visibleQuotas(quotas: readonly RuntimeQuota[] | undefined): RuntimeQuota[] {
  if (!quotas) return []
  return quotas.filter((q) => q.reason !== 'not_found')
}
