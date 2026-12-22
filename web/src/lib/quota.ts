import type { Schemas } from '@/api/client'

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

// Clamped whole percentage (0-100) for display.
export function formatQuotaPercent(remainingPercent: number): number {
  if (!Number.isFinite(remainingPercent)) return 0
  return Math.max(0, Math.min(100, Math.round(remainingPercent)))
}

// Thresholds for non-colour cues: 0% is empty, <=20% is low, above 20% is ok.
export function quotaLevel(remainingPercent: number): QuotaLevel {
  if (!Number.isFinite(remainingPercent) || remainingPercent <= 0) return 'empty'
  if (remainingPercent <= 20) return 'low'
  return 'ok'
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

// Installed CLIs only: a CLI that is not installed (not_found) is left out.
export function visibleQuotas(quotas: readonly RuntimeQuota[] | undefined): RuntimeQuota[] {
  if (!quotas) return []
  return quotas.filter((q) => q.reason !== 'not_found')
}
