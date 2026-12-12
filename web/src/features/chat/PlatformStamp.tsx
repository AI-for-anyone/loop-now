import type { ReactNode } from 'react'
import { AlarmClockIcon, RefreshCwIcon, type LucideIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { sleepWakeNote } from '@/features/sleep/wake-text'
import { t } from '@/i18n'
import { stampSentence } from './stamp-sentence'

// message: an Inbox message started the turn; message-woke: it also woke a sleep early; wake: a sleep ended on its own time;
// cli-update: the turn's CLI process was restarted on the CLI's new version.
export type PlatformStampKind = 'message' | 'message-woke' | 'wake' | 'cli-update'

// A button at the end of the stamp that unfolds something under it (the message that started the turn): expanded says whether it is
// unfolded, controls is the id of what it unfolds while that is shown.
export interface PlatformStampToggle {
  label: string
  expanded: boolean
  controls?: string
  onToggle: () => void
}

// What the platform did between two turns, as a stamp centered on a dashed rule, so it never reads as the Agent's reply: a
// "Platform" tag (riso yellow in Plate, an accent tag in mono), an icon, one plain sentence, the time and, where there is
// something to unfold under it, a toggle. The sentence truncates inside the pill (names shorten first, StampName); at phone width
// the tag, icon and sentence flow as one centered paragraph above the time and toggle.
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
  action?: PlatformStampToggle
  tip?: string
}) {
  const rule = <span aria-hidden="true" data-stamp-rule className="h-0 min-w-4 flex-1 border-t-[1.5px] border-dashed border-hairline-strong [[data-skin=plate]_&]:border-hairline" />
  return (
    <div role="note" aria-label={label} data-platform-stamp={kind} className="flex min-w-0 items-center gap-3 py-1">
      {rule}
      <div
        title={tip || undefined}
        className="flex max-w-[640px] min-w-0 items-center gap-x-2 gap-y-0.5 rounded-[18px] border border-hairline-strong bg-surface-elevated py-1 pr-3.5 pl-1.5 text-[13px] leading-5 text-ink-700 max-sm:flex-col max-sm:px-3 max-sm:py-1.5 [[data-skin=plate]_&]:border-[1.5px] [[data-skin=plate]_&]:shadow-[2px_2px_0_var(--ink)]"
      >
        <span className="flex max-w-full min-w-0 items-center gap-2 max-sm:block max-sm:text-center">
          <span className="shrink-0 rounded-full max-sm:mr-1.5 max-sm:inline-block border border-riso-blue/25 bg-tint-blue px-2 text-[12px] leading-[18px] font-bold text-riso-blue [[data-skin=plate]_&]:border-[1.5px] [[data-skin=plate]_&]:border-ink [[data-skin=plate]_&]:bg-riso-yellow [[data-skin=plate]_&]:font-extrabold [[data-skin=plate]_&]:tracking-[0.04em] [[data-skin=plate]_&]:text-ink">
            {t.chat.platformNote.tag}
          </span>
          <Icon aria-hidden="true" className="size-3.5 shrink-0 max-sm:mr-1 max-sm:inline-block max-sm:align-[-2px]" strokeWidth={2.2} />
          <span data-stamp-sentence className="min-w-0 truncate max-sm:whitespace-normal">
            {sentence ?? label}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <time dateTime={at} className="font-mono text-[12px] text-ink-500 tabular-nums">
            {t.chat.platformNote.at(at)}
          </time>
          {extra && <span className="text-[12px] text-ink-500">{extra}</span>}
          {action && (
            <button
              type="button"
              aria-expanded={action.expanded}
              aria-controls={action.controls}
              onClick={action.onToggle}
              className="cursor-pointer rounded-stamp font-bold whitespace-nowrap text-riso-blue outline-none hover:underline focus-visible:shadow-focus"
            >
              {action.label}
            </button>
          )}
        </span>
      </div>
      {rule}
    </div>
  )
}

// A name inside a stamp's sentence: a long one shortens by itself, so the rest of the sentence stays readable.
export function StampName({ children }: { children: ReactNode }) {
  return (
    <span data-stamp-name className="inline-block max-w-[12em] truncate align-bottom max-sm:max-w-[9em]">
      {children}
    </span>
  )
}

// A sleep that ended on its own time: "Time's up: <Agent> is back on it", with how long it slept when known. The Agent's note
// and the sleep ID are in the tooltip; the instruction the platform wrote for the model is not shown (it is the tooltip only
// when it doesn't match the known wording, so nothing is lost).
export function SleepWakeStamp({ text, at, agentName, sleepId, slept }: { text: string; at: string; agentName: string; sleepId?: string | null; slept?: number }) {
  const parsed = sleepWakeNote(text)
  const tip = [parsed ? parsed.note : text, sleepId && t.sleep.idTip(sleepId)].filter(Boolean).join('\n')
  const sentence = stampSentence(t.chat.platformNote.timeUp, [<StampName>{agentName}</StampName>])
  return <PlatformStamp kind="wake" icon={AlarmClockIcon} label={t.chat.platformNote.timeUp(agentName)} sentence={sentence} at={at} tip={tip} extra={slept === undefined ? undefined : t.sleep.slept(slept)} />
}

// The Agent's CLI updated itself on this computer, and this turn's process was restarted on the new version (before the turn, for the
// update or a change of settings), in the same conversation: "Codex updated to 0.177.3; restarted on the new version", both versions
// in the tooltip.
export function CLIUpdateStamp({ runtimeName, update, at }: { runtimeName: string; update: NonNullable<Schemas['RunSelection']['cliUpdate']>; at: string }) {
  const tip = update.fromVersion && update.toVersion ? t.chat.platformNote.cliUpdatedTip(update.fromVersion, update.toVersion) : undefined
  return <PlatformStamp kind="cli-update" icon={RefreshCwIcon} label={t.chat.platformNote.cliUpdated(runtimeName, update.toVersion)} at={at} tip={tip} />
}
