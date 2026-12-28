import type { ReactNode } from 'react'
import { AlarmClockIcon, ChevronDownIcon, ChevronUpIcon, MailIcon } from 'lucide-react'
import { AgentAvatar, type AgentMood } from '@/components/AgentAvatar'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { useLongMessageFold } from './long-message-fold'

// Presentation only: task adapters never invent a normal Message/Run or query
// the normal Agent's runtime to share these visual components.
// A message sent as an interrupt: tinted fill with an accent border, and a small "Interrupt" tag on the name line.
// wakeSleepId: this message woke a sleep early; the name line is marked "Woke early".
// A long message is folded to its first lines (long-message-fold.ts); foldKey (the message id) keeps it open once the person opened it.
export function UserChatBubble({ text, time, interrupted = false, wakeSleepId, images, foldKey }: { images?: ReactNode; text: string; time: string; interrupted?: boolean; wakeSleepId?: string | null; wide?: boolean; foldKey?: string }) {
  const { fold, open, toggle, regionId, rootRef, bubbleRef, textRef, restRef } = useLongMessageFold(text, foldKey)
  const folded = fold !== null && !open
  const label = open ? t.chat.longMessage.less : t.chat.longMessage.more(fold?.lines ?? 0)
  return (
    <div ref={rootRef} className="flex flex-col items-end gap-1">
      <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-ink-500">
        <span>{t.chat.you}</span> {t.chat.metaSeparator} {time}
        {interrupted && <span className="text-[12px] font-semibold text-pink-text">{t.chat.interruptTag}</span>}
        {wakeSleepId && <EarlyWake sleepId={wakeSleepId} />}
      </span>
      <div
        ref={bubbleRef}
        data-user-bubble
        style={folded ? { minWidth: fold.width } : undefined}
        className={cn(
          'max-w-[82%] rounded-2xl px-4 py-2.5 text-[16px] leading-[1.7] font-normal whitespace-pre-wrap [overflow-wrap:anywhere]',
          interrupted
            ? 'border border-pink-text/40 bg-tint-pink-2 [--fold-bg:var(--tint-pink-2)]'
            : 'border border-hairline bg-surface-hover [--fold-bg:var(--surface-hover)]',
        )}
      >
        <div className="relative">
          {/* Folded, the text after the 8th line is hidden until found (long-message-fold.ts): the browser's find opens it, and a copied
              selection still takes it. The clip only guards the 8 lines while the column is resized. */}
          <div id={regionId} data-fold-region className={cn(folded && 'overflow-clip')} style={folded ? { maxHeight: fold.height } : undefined}>
            <div ref={textRef} data-fold-text>
              {fold ? text.slice(0, fold.split) : text}
              <span ref={restRef} data-fold-rest={folded ? 'folded' : 'open'} className={cn(folded && 'block')}>
                {fold ? text.slice(fold.split) : ''}
              </span>
            </div>
            <div data-fold-images hidden={folded}>
              {images}
            </div>
          </div>
          {folded && <div data-fold-fade aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-linear-to-b from-transparent to-(--fold-bg)" />}
        </div>
        {fold && (
          // The words are drawn from data-label, not written into the button: they are not part of the message, so copying the bubble
          // and the task chat's watch on message text (NodeRecordPanel) see only the message. aria-label names the button.
          <button
            type="button"
            aria-expanded={open}
            aria-controls={regionId}
            aria-label={label}
            data-label={label}
            onClick={toggle}
            className="mt-1 -ml-1 inline-flex cursor-pointer items-center gap-1 rounded-md px-1 text-[13px] leading-6 font-semibold whitespace-nowrap text-ink-500 outline-none after:content-[attr(data-label)] hover:text-ink focus-visible:shadow-focus"
          >
            {open ? <ChevronUpIcon aria-hidden="true" className="size-3.5" strokeWidth={2.4} /> : <ChevronDownIcon aria-hidden="true" className="size-3.5" strokeWidth={2.4} />}
          </button>
        )}
      </div>
    </div>
  )
}

// A message from the platform with content of its own (a task step's message, a message from a sender that isn't an Agent or
// the console): a centered card, labelled with where it came from. Reminders without content of their own are PlatformStamp.
export function PlatformChatReminder({ text, wakeSleepId, label }: { text: string; wakeSleepId?: string | null; label: ReactNode }) {
  return (
    <div role="note" className="riso-tilt max-w-[600px] self-center rounded-card px-5 py-3.5 [--tilt-bg:var(--surface-subtle)] [--tilt-shadow:0_0_0_1px_var(--hairline)]">
      <span className="flex gap-2.5 text-[15.5px] leading-[1.75]">
        <MailIcon aria-hidden="true" className="mt-1 size-4 shrink-0" strokeWidth={2.2} />
        <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
          <span className="mr-3 font-semibold">{label}</span>
          {text}
          {wakeSleepId && <span className="mt-2 block"><EarlyWake sleepId={wakeSleepId} /></span>}
        </span>
      </span>
    </div>
  )
}

// A sleep woken early by a new message: a small marker, with the sleep ID in the hover tooltip.
export function EarlyWake({ sleepId }: { sleepId: string }) {
  return (
    <span data-early-wake title={t.sleep.idTip(sleepId)} className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-bold text-ink-500">
      <AlarmClockIcon aria-hidden="true" className="size-3" strokeWidth={2.4} />
      {t.sleep.wokeEarly}
    </span>
  )
}

export function AgentChatReply({
  agent,
  metadata,
  turnNumber,
  showTurnNumber = false,
  mood,
  children,
}: {
  agent: { id: string; name: string }
  metadata: ReactNode
  // The face above a reply rests; one still being written passes busy, and one that waits for an approval wait.
  mood?: AgentMood
  turnNumber?: number | null
  showTurnNumber?: boolean
  children: ReactNode
}) {
  return (
    <article className="flex min-w-0 flex-col gap-2" aria-label={t.chat.agent}>
      <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-ink-500">
        <AgentAvatar id={agent.id} size="sm" mood={mood} />
        <span className="text-[14.5px] font-semibold text-ink">{agent.name}</span>
        <span aria-hidden="true">{t.chat.metaSeparator}</span>
        {metadata}
        {showTurnNumber && (
          <span
            aria-hidden="true"
            data-turn-number
            className="ml-auto font-mono text-[12px] font-medium text-ink-500 tabular-nums before:content-['#'] empty:hidden"
          >
            {turnNumber ?? ''}
          </span>
        )}
      </div>
      <div className="flex min-w-0 max-w-none flex-col gap-2.5">{children}</div>
    </article>
  )
}
