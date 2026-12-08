import { useId, useState, type ReactNode } from 'react'
import { ChevronDownIcon } from 'lucide-react'
import { BottomSheet } from '@/features/phone/BottomSheet'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { callRow, contextLevel, percent, perSecond, seconds, tokens, type CallFigures } from './call-stats'
import { formatCount, levelStroke, levelText, none, ringText } from './call-stats-view'

// How full the context is, as a small ring: blue, then a warning colour past 80% and red past 95%; a dashed ring when the
// share is not known.
export function ContextRing({ figures, size = 18, className }: { figures: CallFigures; size?: number; className?: string }) {
  const level = contextLevel(figures.share)
  const r = 7
  const length = 2 * Math.PI * r
  const shown = figures.share === null ? 0 : Math.min(1, Math.max(figures.share, 0.02))
  return (
    <svg aria-hidden="true" data-context-ring={level} viewBox="0 0 20 20" width={size} height={size} className={cn('shrink-0 -rotate-90', className)}>
      <circle cx="10" cy="10" r={r} fill="none" strokeWidth="3" className="stroke-hairline-strong" strokeDasharray={figures.share === null ? '2 2.4' : undefined} />
      {figures.share !== null && (
        <circle cx="10" cy="10" r={r} fill="none" strokeWidth="3" strokeLinecap="round" className={levelStroke[level]}
          strokeDasharray={`${shown * length} ${length}`} />
      )}
    </svg>
  )
}

// What the card says when the reply has fewer calls kept than it made, or none: the runtime gave no figures for them,
// or none came yet.
function callsNote(f: CallFigures): string | null {
  const c = t.callStats
  const given = f.calls.length
  if (f.reportedCalls !== null && f.reportedCalls > given) return given === 0 ? c.noPerCall(f.reportedCalls) : c.somePerCall(f.reportedCalls, given)
  return given === 0 ? c.noneYet : null
}

// The card's three tiles, the context bar, the totals and the calls of the reply.
export function CallStatsCard({ figures: f, className }: { figures: CallFigures; className?: string }) {
  const c = t.callStats
  const [details, setDetails] = useState(false)
  const detailsId = useId()
  const level = contextLevel(f.share)
  const callLevel = contextLevel(f.callShare)
  if (!f.hasReply) {
    return (
      <div data-call-stats-card className={cn('flex flex-col gap-1.5 p-4 text-[13px] leading-snug', className)}>
        <p className="font-semibold text-ink">{c.empty}</p>
        <p className="text-ink-500">{c.notGiven}</p>
      </div>
    )
  }
  const note = callsNote(f)
  const tiles: { title: string; value: ReactNode; sub: string; tone?: string; long?: boolean }[] = [
    {
      title: c.speedTitle,
      value: f.speed === null ? none() : <><span>{f.speed.toFixed(1)}</span><span className="ml-1 font-sans text-[12px] font-medium break-normal text-ink-500">{c.speedUnit}</span></>,
      long: f.speed !== null && f.speed >= 1000,
      sub: c.endToEnd(f.endToEnd === null ? none() : f.endToEnd.toFixed(1)),
    },
    {
      title: c.contextTitle,
      value: f.callShare === null ? none() : percent(f.callShare),
      sub: f.callContext === null ? none() : f.callLeft === null || f.callWindow === null ? c.noWindow : c.left(tokens(f.callLeft), tokens(f.callWindow)),
      tone: f.callShare === null ? undefined : levelText[callLevel],
    },
    {
      title: c.cacheTitle,
      value: f.totalCacheHit === null ? none() : percent(f.totalCacheHit, 1),
      sub: c.thisCall(f.callCacheHit === null ? none() : percent(f.callCacheHit, 1)),
    },
  ]
  const share = (part: number | null) => (part === null || f.window === null ? 0 : Math.min(100, (part / f.window) * 100))
  const totals = f.totals
  return (
    <div data-call-stats-card className={cn('flex flex-col gap-3 p-4 text-ink', className)}>
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-[14px] leading-5 font-semibold">
          {c.title}
          {f.open && (
            <span className="inline-flex items-center gap-1 rounded-full bg-tint-blue px-1.5 text-[11px] leading-[18px] font-semibold text-riso-blue">
              <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-riso-blue motion-reduce:animate-none" />
              {c.giving}
            </span>
          )}
        </span>
        {f.call && <span className="rounded-stamp bg-surface-active px-2 font-mono text-[12px] leading-6 font-semibold text-ink-700">{c.callNumber(f.call.seq)}</span>}
      </div>
      {note && (
        <p data-calls-note className="flex flex-col gap-0.5 text-[13px] leading-snug">
          <span className="font-semibold">{note}</span>
          {f.call === null && <span className="text-ink-500">{c.notGiven}</span>}
        </p>
      )}
      {f.call && (
      <dl className="grid grid-cols-3 overflow-hidden rounded-ticket border border-hairline bg-surface-subtle">
        {tiles.map((tile, i) => (
          <div key={tile.title} className={cn('flex min-w-0 flex-col gap-0.5 px-3 py-2.5', i > 0 && 'border-l border-hairline')}>
            <dt className="text-[12px] leading-4 font-medium break-words text-ink-500">{tile.title}</dt>
            <dd className={cn('flex min-w-0 flex-wrap items-baseline font-display-latin leading-7 font-bold break-all tabular-nums tracking-tight', tile.long ? 'text-[17px]' : 'text-[21px]', tile.tone)}>{tile.value}</dd>
            <dd className="font-mono text-[11.5px] leading-4 break-words text-ink-500 tabular-nums">{tile.sub}</dd>
          </div>
        ))}
      </dl>
      )}
      {f.context !== null && (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2 text-[13px]">
          <span className="font-semibold">
            {c.currentContext}
            {f.contextFromEarlier && <span data-context-earlier className="ml-1.5 text-[12px] font-medium text-ink-500">{c.earlierCall}</span>}
          </span>
          <span className="font-mono tabular-nums text-ink-500">
            <b className="font-semibold text-ink">{f.context === null ? none() : formatCount(f.context)}</b>
            {f.window !== null && ` / ${tokens(f.window)}`}
          </span>
        </div>
        <div aria-hidden="true" data-context-bar className="flex h-2 overflow-hidden rounded-full bg-ink/[0.08]">
          {f.fresh !== null || f.cacheRead !== null ? (
            <>
              <span className="h-full bg-riso-blue-soft" style={{ width: `${share(f.cacheRead)}%` }} data-bar="cache" />
              <span className={cn('h-full', level === 'calm' ? 'bg-riso-blue' : level === 'warning' ? 'bg-attention' : 'bg-red')} style={{ width: `${share(f.fresh)}%` }} data-bar="new" />
            </>
          ) : (
            <span className={cn('h-full', level === 'calm' ? 'bg-riso-blue' : level === 'warning' ? 'bg-attention' : 'bg-red')} style={{ width: `${share(f.context)}%` }} data-bar="context" />
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11.5px] text-ink-500 tabular-nums">
          {f.fresh !== null && (
            <span className="inline-flex items-center gap-1"><span aria-hidden="true" className="size-1.5 rounded-full bg-riso-blue" />{c.fresh(formatCount(f.fresh))}</span>
          )}
          {f.cacheRead !== null && (
            <span className="inline-flex items-center gap-1">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-riso-blue-soft" />
              {c.cached(formatCount(f.cacheRead), f.context === null || f.context <= 0 ? none() : percent(f.cacheRead / f.context, 1))}
            </span>
          )}
          {f.left !== null && (
            <span className="ml-auto inline-flex items-center gap-1"><span aria-hidden="true" className="size-1.5 rounded-full border border-ink-500/60" />{c.leftShort(tokens(f.left))}</span>
          )}
        </div>
        {level !== 'calm' && (
          <p data-context-warning className={cn('text-[12.5px] leading-snug font-semibold', levelText[level])}>{level === 'danger' ? c.ringDanger : c.ringWarning}</p>
        )}
      </div>
      )}
      <div className="flex items-center justify-between gap-2 border-t border-hairline pt-2.5 text-[12.5px] text-ink-500">
        <span className="font-mono tabular-nums">
          {totals ? c.totals(totals.replies, totals.calls) : none()}
          {totals?.durationMs != null && ` · ${c.took(seconds(totals.durationMs, 2))}`}
        </span>
        {f.calls.length > 0 && (
          <button
            type="button"
            aria-expanded={details}
            aria-controls={detailsId}
            onClick={() => setDetails((open) => !open)}
            className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-md px-1 font-semibold whitespace-nowrap text-riso-blue outline-none hover:underline focus-visible:shadow-focus"
          >
            {details ? c.hideDetails : c.details}
            <ChevronDownIcon aria-hidden="true" className={cn('size-3.5 transition-transform', details && 'rotate-180')} strokeWidth={2.4} />
          </button>
        )}
      </div>
      {details && f.calls.length > 0 && (
        <div id={detailsId} className="-mx-1 max-h-[220px] overflow-auto">
          <table data-call-table className="w-full border-collapse font-mono text-[11.5px] tabular-nums">
            <thead>
              <tr className="text-left text-ink-500">
                {Object.values(c.columns).map((name, i) => (
                  <th key={name} scope="col" className={cn('px-1 pb-1 font-medium', i > 0 && 'text-right')}>{name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {f.calls.map((call) => {
                const row = callRow(call)
                const count = (v: number | null) => (v === null ? none() : tokens(v))
                return (
                  <tr key={call.seq} className={cn('border-t border-hairline', call.seq === f.call?.seq && 'bg-tint-blue/60')}>
                    <td className="px-1 py-1 font-semibold">{call.seq}</td>
                    <td className="px-1 py-1 text-right">{row.firstTokenMs === null ? none() : seconds(row.firstTokenMs)}</td>
                    <td className="px-1 py-1 text-right">{call.endedAt === null ? (f.replyEnded ? c.unfinished : c.giving) : row.durationMs === null ? none() : seconds(row.durationMs)}</td>
                    <td className="px-1 py-1 text-right">{count(call.input)}</td>
                    <td className="px-1 py-1 text-right">{count(call.cacheRead)}</td>
                    <td className="px-1 py-1 text-right">{count(call.output)}</td>
                    <td className="px-1 py-1 text-right">{row.speed === null ? none() : perSecond(row.speed)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className="mt-1.5 px-1 text-[11.5px] leading-snug text-ink-500">{c.notGiven}</p>
        </div>
      )}
    </div>
  )
}

// Phone: the ring and two figures (context, speed) in one row under the composer; a tap opens the card as a bottom sheet.
export function CallStatsPhone({ figures, live }: { figures: CallFigures; live: boolean }) {
  const [open, setOpen] = useState(false)
  const c = t.callStats
  const level = contextLevel(figures.share)
  return (
    <>
      <button
        type="button"
        data-call-stats-phone
        aria-label={`${ringText(figures)} · ${c.lineLabel}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="mx-auto flex min-h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-full px-2.5 font-mono text-[12px] text-ink-700 tabular-nums outline-none active:bg-surface-hover focus-visible:shadow-focus"
      >
        <ContextRing figures={figures} size={16} />
        <span className={cn('font-semibold', figures.share !== null && levelText[level])}>
          {figures.context === null ? none() : `${tokens(figures.context)}${figures.window === null ? '' : `/${tokens(figures.window)}`}`}
          {figures.share !== null && ` · ${percent(figures.share)}`}
        </span>
        <span aria-hidden="true" className="text-ink-500/60">·</span>
        <span>{c.speed(figures.speed === null ? none() : perSecond(figures.speed))}</span>
        {live && <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-riso-blue motion-reduce:animate-none" />}
      </button>
      <BottomSheet open={open} onOpenChange={setOpen} title={c.sheetTitle}>
        <CallStatsCard figures={figures} className="px-4 pt-1 pb-[max(16px,env(safe-area-inset-bottom))]" />
      </BottomSheet>
    </>
  )
}
