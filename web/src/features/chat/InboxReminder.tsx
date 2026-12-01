import type { ReactNode } from 'react'
import { AlarmClockIcon, MailIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { PluginSenderChip } from '@/features/plugins/ChatLines'
import { useAgentInboxMessage } from '@/api/inbox'
import { partyDisplay } from '@/features/inbox/participants'
import { t } from '@/i18n'
import { PlatformStamp } from './PlatformStamp'

// The first line of the original message, bounded, for the stamp's tooltip.
function firstLine(value: string) {
  const line = value.split('\n').map((part) => part.trim()).find(Boolean) ?? ''
  const chars = Array.from(line.replace(/\s+/gu, ' '))
  return chars.length > 100 ? `${chars.slice(0, 100).join('')}…` : chars.join('')
}

// Draws a node (a plugin sender's chip) where the name goes in a copy sentence, whatever the language's word order.
function withNode(sentence: (name: string) => string, node: ReactNode): ReactNode {
  const mark = '\u0000'
  const [before, after = ''] = sentence(mark).split(mark)
  return <>{before}{node}{after}</>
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
  const say = (name: string) => (wakeSleepId ? copy.messageWoke(name, agentName) : copy.message(name))
  const label = from === null ? (wakeSleepId ? copy.newMessageWoke(agentName) : copy.newMessage) : say(from)
  const sentence = sender?.kind === 'plugin' ? withNode(say, <PluginSenderChip participant={sender} className="max-w-[200px] align-middle" />) : undefined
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
