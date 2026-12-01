import { AlarmClockIcon, MailIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { PluginSenderChip } from '@/features/plugins/ChatLines'
import { useAgentInboxMessage } from '@/api/inbox'
import { partyDisplay } from '@/features/inbox/participants'
import { t } from '@/i18n'
import { PlatformStamp, StampName } from './PlatformStamp'
import { stampSentence } from './stamp-sentence'

// The first line of the original message, bounded, for the stamp's tooltip.
function firstLine(value: string) {
  const line = value.split('\n').map((part) => part.trim()).find(Boolean) ?? ''
  const chars = Array.from(line.replace(/\s+/gu, ' '))
  return chars.length > 100 ? `${chars.slice(0, 100).join('')}…` : chars.join('')
}

// The platform stamp for a turn an Inbox message started: one plain sentence says who sent it and, when it woke a sleep early,
// whom it woke. The message itself is not printed: its first line is the tooltip, and "View message" opens it in the Agent's
// Inbox tab (messageId, only when the original message was found). Never the runtime's reminder instructions; a caller that has
// no original message may pass its own tooltip text (note).
// wakeSleepId: this Inbox message woke a sleep early.
export function InboxReminderLine({
  at,
  agentName,
  sender,
  preview,
  wakeSleepId,
  messageId,
  note,
}: {
  at: string
  agentName: string
  sender?: Schemas['InboxParticipant']
  preview?: string
  wakeSleepId?: string | null
  messageId?: string
  note?: string
}) {
  const copy = t.chat.platformNote
  const source = sender ? partyDisplay(sender) : null
  const from = source ? `${source.title}${source.deleted ? t.chat.inboxReminder.deleted(source.deleted) : ''}` : null
  const label = from === null ? (wakeSleepId ? copy.newMessageWoke(agentName) : copy.newMessage) : wakeSleepId ? copy.messageWoke(from, agentName) : copy.message(from)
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
      label={label}
      sentence={sentence}
      at={at}
      tip={tip}
      action={messageId ? { to: `../inbox?message=${encodeURIComponent(messageId)}`, label: copy.viewMessage } : undefined}
    />
  )
}

export function InboxReminder({ agentId, agentName, messageId, at, wakeSleepId }: { agentId: string; agentName: string; messageId?: string; at: string; wakeSleepId?: string | null }) {
  const original = useAgentInboxMessage(agentId, messageId ?? '', Boolean(messageId))
  const message = original.data && original.data.id === messageId && original.data.to.kind === 'agent' && original.data.to.id === agentId ? original.data : undefined
  return <InboxReminderLine at={at} agentName={agentName} sender={message?.from} preview={message?.preview} wakeSleepId={wakeSleepId} messageId={message?.id} />
}
