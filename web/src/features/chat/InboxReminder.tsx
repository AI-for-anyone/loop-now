import { useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import { AlarmClockIcon, MailIcon } from 'lucide-react'
import { Link } from 'react-router'
import { ApiError, type Schemas } from '@/api/client'
import { useAgentInboxMessage } from '@/api/inbox'
import { ErrorAlert } from '@/components/ErrorAlert'
import { Button } from '@/components/ui/button'
import { PluginSenderChip } from '@/features/plugins/ChatLines'
import { InboxMessageContent } from '@/features/inbox/InboxMessageContent'
import { DeletedMark } from '@/features/inbox/party'
import { partyDisplay } from '@/features/inbox/participants'
import { t } from '@/i18n'
import { FoldToggleContext } from './long-message-fold'
import { PlatformStamp, StampName, type PlatformStampToggle } from './PlatformStamp'
import { stampSentence } from './stamp-sentence'

// The first line of the original message, bounded, for the stamp's tooltip.
function firstLine(value: string) {
  const line = value.split('\n').map((part) => part.trim()).find(Boolean) ?? ''
  const chars = Array.from(line.replace(/\s+/gu, ' '))
  return chars.length > 100 ? `${chars.slice(0, 100).join('')}…` : chars.join('')
}

// The sender as plain text, with the deleted mark in parentheses; null when the sender isn't known.
function senderText(sender: Schemas['InboxParticipant'] | undefined) {
  const source = sender ? partyDisplay(sender) : null
  return source ? `${source.title}${source.deleted ? t.chat.inboxReminder.deleted(source.deleted) : ''}` : null
}

// The stamp's sentence as plain text: who sent the message and, when it woke a sleep early, whom it woke.
function reminderLabel(sender: Schemas['InboxParticipant'] | undefined, agentName: string, wakeSleepId: string | null | undefined) {
  const copy = t.chat.platformNote
  const from = senderText(sender)
  return from === null ? (wakeSleepId ? copy.newMessageWoke(agentName) : copy.newMessage) : wakeSleepId ? copy.messageWoke(from, agentName) : copy.message(from)
}

// The platform stamp for a turn an Inbox message started: one plain sentence says who sent it and, when it woke a sleep early,
// whom it woke. The message itself is not printed in the stamp: its first line is the tooltip, and the toggle ("View message", only
// where the chat knows the message, see InboxReminder) unfolds it under the stamp. Never the runtime's reminder instructions; a
// caller that has no original message may pass its own tooltip text (note).
// wakeSleepId: this Inbox message woke a sleep early.
export function InboxReminderLine({
  at,
  agentName,
  sender,
  preview,
  wakeSleepId,
  toggle,
  note,
}: {
  at: string
  agentName: string
  sender?: Schemas['InboxParticipant']
  preview?: string
  wakeSleepId?: string | null
  toggle?: PlatformStampToggle
  note?: string
}) {
  const copy = t.chat.platformNote
  const from = senderText(sender)
  // A plugin sender keeps its chip; names shorten by themselves.
  const who = sender?.kind === 'plugin' ? <PluginSenderChip participant={sender} className="max-w-[200px] align-bottom" /> : <StampName>{from}</StampName>
  const agent = <StampName>{agentName}</StampName>
  const sentence =
    from === null
      ? wakeSleepId
        ? stampSentence(copy.newMessageWoke, [agent])
        : copy.newMessage
      : wakeSleepId
        ? stampSentence(copy.messageWoke, [who, agent])
        : stampSentence(copy.message, [who])
  const tip = [note ?? (preview ? firstLine(preview) : ''), wakeSleepId ? t.sleep.idTip(wakeSleepId) : ''].filter(Boolean).join('\n')
  return (
    <PlatformStamp
      kind={wakeSleepId ? 'message-woke' : 'message'}
      icon={wakeSleepId ? AlarmClockIcon : MailIcon}
      label={reminderLabel(sender, agentName, wakeSleepId)}
      sentence={sentence}
      at={at}
      tip={tip}
      action={toggle}
    />
  )
}

// The stamps whose message the person unfolded, kept while the page lives (not saved): a stamp mounted again, after scrolling
// through history or coming back to the Agent, shows its message the way the person left it.
const unfolded = new Set<string>()

// The stamp in an Agent's chat, for the Inbox message that started the turn (messageId; none for an older turn without one). The
// message is read once, for the sender; "View message" unfolds the whole message right under the stamp and "Hide" folds it again.
// Reading it never changes its read state, and the chat never scrolls for it: the chat stops following the newest content while the
// message unfolds (FoldToggleContext), so the stamp stays where it is on screen and the message grows downward.
// stampId: the reminder's own message ID, which keeps the open state per stamp.
export function InboxReminder({
  agentId,
  agentName,
  messageId,
  stampId,
  at,
  wakeSleepId,
}: {
  agentId: string
  agentName: string
  messageId?: string
  stampId?: string
  at: string
  wakeSleepId?: string | null
}) {
  const original = useAgentInboxMessage(agentId, messageId ?? '', Boolean(messageId))
  const message = original.data && original.data.id === messageId && original.data.to.kind === 'agent' && original.data.to.id === agentId ? original.data : undefined
  const key = stampId ?? messageId
  const [open, setOpen] = useState(() => key !== undefined && unfolded.has(key))
  const toggled = useRef(false)
  const onToggle = useContext(FoldToggleContext)
  const cardId = useId()

  useLayoutEffect(() => {
    if (!toggled.current) return
    toggled.current = false
    onToggle?.(open)
  }, [open, onToggle])

  const toggle = () => {
    const next = !open
    if (key !== undefined) {
      if (next) unfolded.add(key)
      else unfolded.delete(key)
    }
    toggled.current = true
    setOpen(next)
  }

  const line = (
    <InboxReminderLine
      at={at}
      agentName={agentName}
      sender={message?.from}
      preview={message?.preview}
      wakeSleepId={wakeSleepId}
      toggle={messageId ? { label: open ? t.chat.platformNote.hideMessage : t.chat.platformNote.viewMessage, expanded: open, controls: open ? cardId : undefined, onToggle: toggle } : undefined}
    />
  )
  if (!messageId) return line
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      {line}
      {open && <StampMessage id={cardId} label={reminderLabel(message?.from, agentName, wakeSleepId)} agentId={agentId} message={message} original={original} />}
    </div>
  )
}

// The unfolded message, as wide as the chat's column: who sent it and when, a link to it in the Agent's Inbox tab, then the whole
// message as the Inbox tab shows it. A region named by the stamp's sentence. While it loads one line stands in for it; a failed read
// shows the error with a retry; a message that no longer exists (or isn't this Agent's) is one plain line.
function StampMessage({
  id,
  label,
  agentId,
  message,
  original,
}: {
  id: string
  label: string
  agentId: string
  message: Schemas['InboxMessage'] | undefined
  original: ReturnType<typeof useAgentInboxMessage>
}) {
  if (!message) {
    const gone = original.data !== undefined || (original.error instanceof ApiError && original.error.status === 404)
    return (
      <section id={id} aria-label={label} data-stamp-message={gone ? 'gone' : original.isError ? 'error' : 'loading'} className="min-w-0">
        {gone ? (
          <p className="text-center text-[13.5px] leading-6 text-ink-500">{t.chat.platformNote.messageGone}</p>
        ) : original.isError ? (
          <div className="flex flex-wrap items-center gap-2.5">
            <ErrorAlert error={original.error} className="min-w-0 flex-[1_1_240px]" />
            <Button size="sm" variant="secondary" disabled={original.isFetching} onClick={() => void original.refetch()}>
              {t.common.retry}
            </Button>
          </div>
        ) : (
          <p className="text-center text-[13.5px] leading-6 text-ink-500">{t.common.loading}</p>
        )}
      </section>
    )
  }
  const sender = partyDisplay(message.from)
  return (
    <section
      id={id}
      aria-label={label}
      data-stamp-message="message"
      className="min-w-0 rounded-card border border-hairline-strong bg-surface-elevated px-4 py-3 sm:px-5 [[data-skin=plate]_&]:border-[1.5px] [[data-skin=plate]_&]:shadow-[2px_2px_0_var(--ink)]"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        {message.from.kind === 'plugin' ? (
          <PluginSenderChip participant={message.from} className="max-w-full" />
        ) : (
          <span className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="min-w-0 truncate text-[14px] font-semibold text-ink">{sender.title}</span>
            {sender.deleted && <DeletedMark label={sender.deleted} />}
            {sender.address && <span className="min-w-0 truncate font-mono text-[11.5px] text-ink-500">{sender.address}</span>}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-3">
          <time dateTime={message.createdAt} className="font-mono text-[12px] text-ink-500 tabular-nums">
            {t.inbox.time(message.createdAt)}
          </time>
          <Link
            to={`../inbox?message=${encodeURIComponent(message.id)}`}
            className="rounded-stamp text-[12.5px] font-semibold whitespace-nowrap text-riso-blue outline-none hover:underline focus-visible:shadow-focus"
          >
            {t.chat.platformNote.openInInbox}
          </Link>
        </span>
      </header>
      <div className="mt-2.5 min-w-0 text-[15px] leading-[1.85]">
        <InboxMessageContent message={message} owner={{ kind: 'agent', agentId }} />
      </div>
    </section>
  )
}
