import { AlertTriangle, Ban, ChevronDown, RefreshCw } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import type { Schemas } from '@/api/client'
import { useRefreshRuntimeQuotas, useRuntimeQuotas } from '@/api/queries'
import { RuntimeMark } from '@/components/runner-picker/RuntimeMark'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { foldQuota, formatQuotaPercent, quotaAge, quotaLevel, visibleQuotas, type QuotaFold, type QuotaLevel, type RuntimeQuota, type RuntimeQuotaWindow } from '@/lib/quota'
import { useRuntimeLookup, type RuntimeDefinition } from '@/lib/runtime'
import { readIds, writeIds } from '@/lib/stored-ids'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import { Card } from './StatsCards'

const copy = t.stats.quotas

function barFillClass(level: QuotaLevel): string {
  if (level === 'empty') return 'bg-red'
  if (level === 'low') return 'bg-attention'
  return 'bg-riso-blue'
}

function formatReadAt(iso: string, nowMs: number): string {
  const diffMs = Math.max(0, nowMs - new Date(iso).getTime())
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return copy.justNow
  if (mins < 60) return copy.minutesAgo(mins)
  return copy.hoursAgo(Math.floor(mins / 60))
}

// The time alone for a 5-hour limit and the weekday for one within the coming days; a reset further away, or already past (figures kept
// after a failed read), gets its date.
function formatReset(iso: string | null, period: RuntimeQuotaWindow['period'], nowMs: number): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const ahead = date.getTime() - nowMs
  if (ahead < 0 || ahead > 6 * 86_400_000) return copy.resetsDate(iso)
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

const levelText = { empty: 'text-red-text', low: 'text-pink-text' } as const

// The mark of a limit that is low or used up; children, when given, says which limit it is about.
function StatusStamp({ level, children }: { level: QuotaLevel; children?: ReactNode }) {
  if (level === 'ok') return null
  if (level === 'empty') {
    return (
      <span
        data-quota-level="empty"
        className="inline-flex max-w-full items-center gap-1 rounded-stamp bg-tint-red px-1.5 py-0.5 text-[11px] leading-none font-medium text-red-text ring-1 ring-red/25"
      >
        <Ban aria-hidden="true" className="size-3 shrink-0" />
        <span className="min-w-0">{children ?? copy.depleted}</span>
      </span>
    )
  }
  return (
    <span
      data-quota-level="low"
      className="inline-flex max-w-full items-center gap-1 rounded-stamp bg-tint-yellow px-1.5 py-0.5 text-[11px] leading-none font-medium text-pink-text ring-1 ring-attention/35"
    >
      <AlertTriangle aria-hidden="true" className="size-3 shrink-0" />
      <span className="min-w-0">{children ?? copy.low}</span>
    </span>
  )
}

function MeterBar({ pct, level, height }: { pct: number; level: QuotaLevel; height: string }) {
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

// The CLIs the person has opened, kept in this browser.
const OPENED_KEY = 'loop-now.quota-opened'

// Every limit of every CLI sits in these columns, so all bars start at the same place, are as long as each other, and stay there when a CLI is
// opened. On a narrow card a limit takes two rows: its name and figure, then its bar and when it resets. The name is never cut there: a mark
// that does not fit beside it goes under the figure. The one-row layout needs 596px beside the bar, so it starts where the bar has room.
const COLUMNS =
  'flex flex-col gap-1.5 @[780px]:grid @[780px]:grid-cols-[11.5rem_12.5rem_minmax(0,1fr)_8.5rem_1.75rem] @[780px]:items-center @[780px]:gap-x-3'

// head: the line of the CLI itself, with its name beside the figure on a narrow card too.
function LimitLine({ name, window, nowMs, head = false, action }: { name: ReactNode; window: RuntimeQuotaWindow; nowMs: number; head?: boolean; action?: ReactNode }) {
  const pct = formatQuotaPercent(window.remainingPercent)
  const level = quotaLevel(window.remainingPercent)
  return (
    <div className={cn(COLUMNS, head && '@[780px]:min-h-7')}>
      <div className={cn('@[780px]:contents', head ? 'flex min-h-7 items-center gap-2' : 'flex flex-col gap-1.5')}>
        {name && <div className="min-w-0 shrink-0">{name}</div>}
        <div
          className={cn(
            'flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] tabular-nums @[780px]:col-start-2 @[780px]:justify-start @[780px]:pl-0',
            head ? 'min-w-0 flex-1 justify-end' : 'pl-7',
          )}
        >
          <span className={cn('whitespace-nowrap', head ? 'font-semibold' : 'font-medium', level === 'ok' ? (head ? 'text-ink' : 'text-ink-700') : levelText[level])}>{windowLabel(window)}</span>
          <StatusStamp level={level} />
        </div>
        {head && <div className="size-7 shrink-0 @[780px]:col-start-5 @[780px]:row-start-1">{action}</div>}
      </div>
      <div className="flex items-center gap-2 pl-7 @[780px]:contents">
        <div className="min-w-0 flex-1 @[780px]:col-start-3 @[780px]:row-start-1">
          <MeterBar pct={pct} level={level} height={head ? 'h-2' : 'h-1.5'} />
        </div>
        <span className="min-h-4 w-[7.75rem] shrink-0 text-right text-[12px] whitespace-nowrap text-ink-500 tabular-nums @[780px]:col-start-4 @[780px]:row-start-1 @[780px]:w-auto">
          {formatReset(window.resetsAt, window.period, nowMs)}
        </span>
      </div>
    </div>
  )
}

// Small type under a limit, starting where its figure starts.
const UNDER = 'pl-7 @[780px]:pl-[12.25rem]'

// What a folded limit is called on the folded line: a week goes by the models it covers, any other by its period too.
function foldedName(window: RuntimeQuotaWindow): string {
  const period = copy.periods[window.period]
  if (window.scope === null) return period
  return window.period === 'week' ? window.scope : copy.foldedName(window.scope, period)
}

function FoldedAlerts({ folded }: { folded: QuotaFold['folded'] }) {
  return folded.flatMap((group) =>
    group.windows.map((window, i) => {
      const level = quotaLevel(window.remainingPercent)
      if (level === 'ok') return null
      const name = foldedName(window)
      return (
        <StatusStamp key={`${group.scope}:${i}`} level={level}>
          {level === 'empty' ? copy.foldedDepleted(name) : copy.foldedLow(name, formatQuotaPercent(window.remainingPercent))}
        </StatusStamp>
      )
    }),
  )
}

// One CLI: a line with its week, and an arrow for everything else when there is more.
function QuotaEntry({ def, fold, open, onToggle, nowMs }: { def: RuntimeDefinition; fold: QuotaFold; open: boolean; onToggle: () => void; nowMs: number }) {
  const restId = useId()
  const { head, folded } = fold
  const alerts = !open && folded.some((group) => group.windows.some((w) => quotaLevel(w.remainingPercent) !== 'ok'))
  return (
    <div className="flex flex-col gap-1.5">
      <LimitLine
        head
        name={
          <span className="flex items-center gap-2">
            <RuntimeMark runtime={def} className="size-5 shrink-0" />
            <span className="truncate text-[14px] font-semibold text-ink">{def.name}</span>
          </span>
        }
        window={head}
        nowMs={nowMs}
        action={
          folded.length > 0 && (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={open ? restId : undefined}
              aria-label={copy.more(def.name)}
              title={copy.more(def.name)}
              onClick={onToggle}
              className="relative flex size-7 items-center justify-center rounded-input text-ink-500 after:absolute after:-inset-y-1.5 after:right-0 after:-left-2 hover:bg-surface-subtle hover:text-ink"
            >
              <ChevronDown aria-hidden="true" className={cn('size-4 transition-transform', open && 'rotate-180')} />
            </button>
          )
        }
      />
      {(head.scope !== null || alerts) && (
        <div className={cn(UNDER, 'flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-500')}>
          {head.scope !== null && <span>{head.scope}</span>}
          {alerts && <FoldedAlerts folded={folded} />}
        </div>
      )}
      {open && folded.length > 0 && (
        <div id={restId} className="flex flex-col gap-3 pb-1">
          {folded.map((group) => {
            const own = group.scope === head.scope
            const detail = group.detail && <p className={cn(UNDER, 'text-[11.5px] leading-snug [overflow-wrap:anywhere] text-ink-500')}>{group.detail}</p>
            return (
              <div key={group.scope ?? '__all__'} className="flex flex-col gap-2.5 @[780px]:gap-2">
                {own && detail}
                {group.windows.map((window, i) => (
                  <LimitLine
                    key={i}
                    name={!own && i === 0 && <span className="block pl-7 text-[13px] leading-snug font-medium text-ink-700">{group.scope ?? copy.allModels}</span>}
                    window={window}
                    nowMs={nowMs}
                  />
                ))}
                {!own && detail}
              </div>
            )
          })}
        </div>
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

// Local CLI plan remaining card on the Stats first tab: one line for each CLI, the rest folded.
// Only mounted while the first tab is active so GET /runtime-quotas is never called in the background.
export function RuntimeQuotasCard({ hideWhenEmpty = false }: { hideWhenEmpty?: boolean }) {
  const quotas = useRuntimeQuotas(true)
  const refresh = useRefreshRuntimeQuotas()
  const lookup = useRuntimeLookup()
  const now = useNow(30_000)
  const [opened, setOpened] = useState(() => readIds(OPENED_KEY) ?? [])
  const toggle = (runtime: string) => {
    setOpened((prev) => {
      const next = prev.includes(runtime) ? prev.filter((id) => id !== runtime) : [...prev, runtime]
      writeIds(OPENED_KEY, next)
      return next
    })
  }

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
        <div className="@container divide-y divide-hairline">
          {visible.map((q) => {
            const def = lookup.get(q.runtime) ?? fallbackDefinition(q.runtime, lookup.name(q.runtime))
            const fold = foldQuota(q.windows)

            if (!fold) {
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

            return (
              <div key={q.runtime} className="flex flex-col gap-2.5 py-3 first:pt-1 last:pb-1">
                {q.reason === 'read_failed' && q.readAt && (
                  <p role="status" className="flex items-center gap-1.5 text-[12px] font-medium text-pink-text">
                    <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
                    <span>{copy.readFailedStale(quotaAge(q.readAt, now))}</span>
                  </p>
                )}
                <QuotaEntry def={def} fold={fold} open={opened.includes(q.runtime)} onToggle={() => toggle(q.runtime)} nowMs={now} />
              </div>
            )
          })}
        </div>
      )}
    </Card>
  )
}
