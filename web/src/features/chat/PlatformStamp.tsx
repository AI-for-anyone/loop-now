import type { ReactNode } from 'react'
import { AlarmClockIcon, type LucideIcon } from 'lucide-react'
import { Link } from 'react-router'
import { sleepWakeNote } from '@/features/sleep/wake-text'
import { t } from '@/i18n'

// message: an Inbox message started the turn; message-woke: it also woke a sleep early; wake: a sleep ended on its own time.
export type PlatformStampKind = 'message' | 'message-woke' | 'wake'

// What the platform did between two turns, as a stamp centered on a dashed rule, so it never reads as the Agent's reply: a
// "Platform" tag (riso yellow in Plate, an accent tag in mono), an icon, one plain sentence, the time and, where there is
// something to open, an action. The sentence truncates inside the pill; at phone width the pill folds into two centered lines.
// label is the whole sentence as text, for screen readers; sentence is what is drawn when it holds more than text (a plugin
// sender's chip). tip is the hover tooltip (the first line of the message, the Agent's note).
export function PlatformStamp({
  kind,
  icon: Icon,
  label,
  sentence,
  at,
  extra,
  action,
  tip,
}: {
  kind: PlatformStampKind
  icon: LucideIcon
  label: string
  sentence?: ReactNode
  at: string
  extra?: string
  action?: { to: string; label: string }
  tip?: string
}) {
  const rule = <span aria-hidden="true" data-stamp-rule className="h-0 min-w-4 flex-1 border-t-[1.5px] border-dashed border-hairline-strong [[data-skin=plate]_&]:border-hairline" />
  return (
    <div role="note" aria-label={label} data-platform-stamp={kind} className="flex min-w-0 items-center gap-3 py-1">
      {rule}
      <div
        title={tip || undefined}
        className="flex max-w-[600px] min-w-0 items-center gap-x-2 gap-y-0.5 rounded-[18px] border border-hairline-strong bg-surface-elevated py-1 pr-3.5 pl-1.5 text-[13px] leading-5 text-ink-700 max-sm:flex-col max-sm:px-3 max-sm:py-1.5 [[data-skin=plate]_&]:border-[1.5px] [[data-skin=plate]_&]:shadow-[2px_2px_0_var(--ink)]"
      >
        <span className="flex max-w-full min-w-0 items-center gap-2">
          <span className="shrink-0 rounded-full border border-riso-blue/25 bg-tint-blue px-2 text-[12px] leading-[18px] font-bold text-riso-blue [[data-skin=plate]_&]:border-[1.5px] [[data-skin=plate]_&]:border-ink [[data-skin=plate]_&]:bg-riso-yellow [[data-skin=plate]_&]:font-extrabold [[data-skin=plate]_&]:tracking-[0.04em] [[data-skin=plate]_&]:text-ink">
            {t.chat.platformNote.tag}
          </span>
          <Icon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2.2} />
          <span data-stamp-sentence className="min-w-0 truncate">
            {sentence ?? label}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <time dateTime={at} className="font-mono text-[12px] text-ink-500 tabular-nums">
            {t.chat.platformNote.at(at)}
          </time>
          {extra && <span className="text-[12px] text-ink-500">{extra}</span>}
          {action && (
            <Link to={action.to} className="rounded-stamp font-bold whitespace-nowrap text-riso-blue outline-none hover:underline focus-visible:shadow-focus">
              {action.label}
            </Link>
          )}
        </span>
      </div>
      {rule}
    </div>
  )
}

// A sleep that ended on its own time: "Time's up: <Agent> is back on it", with how long it slept when known. The Agent's note
// and the sleep ID are in the tooltip; the instruction the platform wrote for the model is not shown (it is the tooltip only
// when it doesn't match the known wording, so nothing is lost).
export function SleepWakeStamp({ text, at, agentName, sleepId, slept }: { text: string; at: string; agentName: string; sleepId?: string | null; slept?: number }) {
  const parsed = sleepWakeNote(text)
  const tip = [parsed ? parsed.note : text, sleepId && t.sleep.idTip(sleepId)].filter(Boolean).join('\n')
  return <PlatformStamp kind="wake" icon={AlarmClockIcon} label={t.chat.platformNote.timeUp(agentName)} at={at} tip={tip} extra={slept === undefined ? undefined : t.sleep.slept(slept)} />
}
