import { AlertTriangle, Ban, RefreshCw } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { useRefreshRuntimeQuotas, useRuntimeQuotas } from '@/api/queries'
import { RuntimeMark } from '@/components/runner-picker/RuntimeMark'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { formatQuotaPercent, groupQuotaScopes, quotaLevel, visibleQuotas, type QuotaLevel, type RuntimeQuota, type RuntimeQuotaWindow } from '@/lib/quota'
import { useRuntimeLookup, type RuntimeDefinition } from '@/lib/runtime'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import { Card } from './StatsCards'

const copy = t.stats.quotas

function barFillClass(level: QuotaLevel): string {
  if (level === 'empty') return 'bg-red'
  if (level === 'low') return 'bg-attention'
  return 'bg-riso-blue'
}

function formatAge(iso: string, nowMs: number): string {
  const diffMs = Math.max(0, nowMs - new Date(iso).getTime())
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return copy.ageJustNow
  if (mins < 60) return copy.ageMinutes(mins)
  return copy.ageHours(Math.floor(mins / 60))
}

function formatReadAt(iso: string, nowMs: number): string {
  const diffMs = Math.max(0, nowMs - new Date(iso).getTime())
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return copy.justNow
  if (mins < 60) return copy.minutesAgo(mins)
  return copy.hoursAgo(Math.floor(mins / 60))
}

function formatReset(iso: string | null, period: RuntimeQuotaWindow['period']): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const time = `${hh}:${mm}`
  if (period === 'five_hours') return copy.resetsTime(time)
  const day = copy.weekdays[date.getDay()] ?? ''
  return copy.resetsDayTime(day, time)
}

function windowLabel(window: RuntimeQuotaWindow): string {
  const pct = formatQuotaPercent(window.remainingPercent)
  if (window.period === 'week') return copy.week(pct)
  if (window.period === 'five_hours') return copy.fiveHours(pct)
  if (window.period === 'month') return copy.month(pct)
  return copy.other(pct)
}

function reasonText(reason: NonNullable<RuntimeQuota['reason']>): string {
  if (reason === 'not_found') return ''
  return copy.reasons[reason]
}

function StatusStamp({ level }: { level: QuotaLevel }) {
  if (level === 'ok') return null
  if (level === 'empty') {
    return (
      <span
        data-quota-level="empty"
        className="inline-flex shrink-0 items-center gap-1 rounded-stamp bg-tint-red px-1.5 py-0.5 text-[11px] leading-none font-medium text-red-text ring-1 ring-red/25"
      >
        <Ban aria-hidden="true" className="size-3 shrink-0" />
        {copy.depleted}
      </span>
    )
  }
  return (
    <span
      data-quota-level="low"
      className="inline-flex shrink-0 items-center gap-1 rounded-stamp bg-tint-yellow px-1.5 py-0.5 text-[11px] leading-none font-medium text-pink-text ring-1 ring-attention/35"
    >
      <AlertTriangle aria-hidden="true" className="size-3 shrink-0" />
      {copy.low}
    </span>
  )
}

function MeterBar({ pct, height = 'h-2' }: { pct: number; height?: string }) {
  const level = quotaLevel(pct)
  return (
    <div
      aria-hidden="true"
      className={cn(
        'w-full overflow-hidden rounded-full',
        height,
        level === 'empty' ? 'bg-tint-red ring-1 ring-red/30' : 'bg-surface-subtle ring-1 ring-hairline',
      )}
    >
      {pct > 0 && (
        <div
          className={cn('h-full rounded-full transition-all', barFillClass(level))}
          style={{ width: `${Math.min(100, Math.max(pct, 2))}%` }}
        />
      )}
    </div>
  )
}

function fallbackDefinition(id: Schemas['AgentRuntime'], name: string): RuntimeDefinition {
  return {
    id,
    name,
    providers: [],
    isDefault: false,
    capabilities: {
      realHome: false,
      nativeCommands: false,
      stopEndsBackgroundTasks: false,
      permissionModes: [],
      permissionAsksByOwnRules: false,
      workingDirectory: false,
      localConfig: false,
      chrome: false,
    },
    minVersion: null,
    setup: null,
    acpCommandId: null,
  }
}

// Local CLI plan remaining card on the Stats first tab (Variant A: structured list rows).
// Only mounted while the first tab is active so GET /runtime-quotas is never called in the background.
export function RuntimeQuotasCard({ hideWhenEmpty = false }: { hideWhenEmpty?: boolean }) {
  const quotas = useRuntimeQuotas(true)
  const refresh = useRefreshRuntimeQuotas()
  const lookup = useRuntimeLookup()
  const now = useNow(30_000)

  const visible = visibleQuotas(quotas.data?.quotas)
  if (hideWhenEmpty && visible.length === 0) return null
  const anyReading = visible.some((q) => q.reading)
  const latestReadAt = visible.reduce<string | null>((latest, q) => {
    if (!q.readAt) return latest
    if (!latest || q.readAt > latest) return q.readAt
    return latest
  }, null)

  const busy = refresh.isPending || anyReading

  const aside = (
    <div className="flex items-center gap-2.5">
      {anyReading ? (
        <span className="text-[12px] text-ink-500">{copy.refreshing}</span>
      ) : latestReadAt ? (
        <span className="text-[12px] text-ink-500 tabular-nums">{formatReadAt(latestReadAt, now)}</span>
      ) : null}
      <Button
        type="button"
        variant="secondary"
        size="xs"
        disabled={busy}
        onClick={() => refresh.mutate()}
        className="gap-1"
      >
        <RefreshCw aria-hidden="true" className={cn('size-3', busy && 'animate-spin')} />
        {copy.refresh}
      </Button>
    </div>
  )

  return (
    <Card title={copy.title} unit={copy.scopeNote} aside={aside}>
      {quotas.isLoading && !quotas.data ? (
        <div aria-busy="true" className="flex flex-col gap-2.5 py-1">
          <span className="riso-skeleton h-10 rounded-input" />
          <span className="riso-skeleton h-10 rounded-input" />
          <span className="riso-skeleton h-10 rounded-input" />
        </div>
      ) : quotas.isError && !quotas.data ? (
        <p role="status" className="py-1 text-[13px] text-red-text">
          {copy.reasons.read_failed}
        </p>
      ) : visible.length === 0 ? (
        <p className="py-1 text-[13px] text-ink-500">{copy.empty}</p>
      ) : (
        <div className="divide-y divide-hairline">
          {visible.map((q) => {
            const def = lookup.get(q.runtime) ?? fallbackDefinition(q.runtime, lookup.name(q.runtime))
            const rows = groupQuotaScopes(q.windows)
            const hasFigures = rows.length > 0

            if (!hasFigures) {
              return (
                <div
                  key={q.runtime}
                  className="flex flex-col gap-1.5 py-3 first:pt-1 last:pb-1 sm:flex-row sm:items-center sm:gap-4"
                >
                  <div className="flex w-44 shrink-0 items-center gap-2">
                    <RuntimeMark runtime={def} className="size-5 shrink-0" />
                    <span className="truncate text-[14px] font-semibold text-ink">{def.name}</span>
                  </div>
                  <p className="text-[13px] text-ink-500">
                    {q.reading ? copy.reading : q.reason ? reasonText(q.reason) : copy.reading}
                  </p>
                </div>
              )
            }

            const allScoped = rows.every((r) => r.scope !== null)

            return (
              <div key={q.runtime} className="flex flex-col gap-2.5 py-3 first:pt-1 last:pb-1">
                {q.reason === 'read_failed' && q.readAt && (
                  <p role="status" className="flex items-center gap-1.5 text-[12px] font-medium text-pink-text">
                    <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
                    <span>{copy.readFailedStale(formatAge(q.readAt, now))}</span>
                  </p>
                )}
                {rows.map((row, idx) => {
                  const isFirst = idx === 0
                  const showCliHeaderOnTop = isFirst && allScoped
                  const isIndentedScope = row.scope !== null
                  const mainWin = row.week ?? row.month ?? row.other[0] ?? null
                  const mainPct = mainWin ? formatQuotaPercent(mainWin.remainingPercent) : null
                  const mainLevel = mainWin ? quotaLevel(mainWin.remainingPercent) : 'ok'
                  const fivePct = row.fiveHours ? formatQuotaPercent(row.fiveHours.remainingPercent) : null
                  const fiveLevel = row.fiveHours ? quotaLevel(row.fiveHours.remainingPercent) : 'ok'

                  return (
                    <div key={row.scope ?? '__all__'} className="flex flex-col gap-2">
                      {showCliHeaderOnTop && (
                        <div className="flex items-center gap-2">
                          <RuntimeMark runtime={def} className="size-5 shrink-0" />
                          <span className="text-[14px] font-semibold text-ink">{def.name}</span>
                        </div>
                      )}
                      <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[190px_minmax(0,1fr)_220px] sm:gap-4">
                        {/* Left: CLI or scope name */}
                        <div
                          className={cn(
                            'flex min-w-0 items-center gap-2',
                            isIndentedScope && 'ml-2 border-l-2 border-hairline pl-3',
                          )}
                        >
                          {isFirst && !showCliHeaderOnTop && (
                            <RuntimeMark runtime={def} className="size-5 shrink-0" />
                          )}
                          <div className="flex min-w-0 flex-col">
                            <span
                              className={cn(
                                'truncate leading-snug',
                                row.scope ? 'text-[13px] font-medium text-ink-700' : 'text-[14px] font-semibold text-ink',
                              )}
                            >
                              {row.scope ?? def.name}
                            </span>
                            {row.detail && (
                              <span className="truncate text-[11.5px] leading-snug text-ink-500" title={row.detail}>
                                {row.detail}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Middle: Weekly (or month/other) remaining */}
                        <div className="flex min-w-0 flex-col gap-1">
                          {mainWin && mainPct !== null ? (
                            <>
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] tabular-nums">
                                <span
                                  className={cn(
                                    'font-semibold',
                                    mainLevel === 'empty'
                                      ? 'text-red-text'
                                      : mainLevel === 'low'
                                        ? 'text-pink-text'
                                        : 'text-ink',
                                  )}
                                >
                                  {windowLabel(mainWin)}
                                </span>
                                <StatusStamp level={mainLevel} />
                                {mainWin.resetsAt && (
                                  <span className="ml-auto text-[12px] text-ink-500">
                                    {formatReset(mainWin.resetsAt, mainWin.period)}
                                  </span>
                                )}
                              </div>
                              <MeterBar pct={mainPct} />
                            </>
                          ) : (
                            <span className="text-[12.5px] text-ink-500">{t.stats.none}</span>
                          )}
                        </div>

                        {/* Right: 5-hour remaining */}
                        <div
                          className={cn(
                            'min-w-0 flex-col gap-1 sm:flex sm:border-l sm:border-hairline sm:pl-4',
                            row.fiveHours ? 'flex' : 'hidden',
                          )}
                        >
                          {row.fiveHours && fivePct !== null ? (
                            <>
                              <div className="flex items-center justify-between gap-2 text-[12.5px] tabular-nums">
                                <span
                                  className={cn(
                                    'font-medium',
                                    fiveLevel === 'empty'
                                      ? 'text-red-text'
                                      : fiveLevel === 'low'
                                        ? 'text-pink-text'
                                        : 'text-ink-700',
                                  )}
                                >
                                  {windowLabel(row.fiveHours)}
                                </span>
                                {row.fiveHours.resetsAt && (
                                  <span className="text-[11.5px] text-ink-500">
                                    {formatReset(row.fiveHours.resetsAt, 'five_hours')}
                                  </span>
                                )}
                              </div>
                              <MeterBar pct={fivePct} height="h-1.5" />
                            </>
                          ) : (
                            <span className="text-[12px] text-ink-500">{t.stats.none}</span>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      )}
    </Card>
  )
}
