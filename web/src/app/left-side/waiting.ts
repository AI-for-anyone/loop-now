import type { Schemas } from '@/api/client'
import { partyName } from '@/features/inbox/participants'
import { withoutRun } from '@/features/permissions/approval-words'
import { t } from '@/i18n'

type Item = Schemas['InboxPendingItem']
type Kind = Schemas['PermissionRequest']['kind']

const text = t.leftSide

// The server's text of an approval question starts with "Permission request (in a reply, file change): <title>". Only the kind and
// the title are taken from it; the sentence itself is for the Agents and is never shown.
const approvalText = /^Permission request \([^,)]*(?:, ([^)]*))?\): ([^\n]*)/
const kinds: readonly Kind[] = ['command', 'file_change', 'tool', 'network', 'other', 'manage']

function readApproval(preview: string): { kind: Kind | null; title: string | null } {
  const match = approvalText.exec(preview)
  if (!match) return { kind: null, title: null }
  const kind = match[1]?.trim().replaceAll(' ', '_')
  return { kind: kinds.find((known) => known === kind) ?? null, title: match[2].trim() || null }
}

// The first line of a message without its Markdown marks.
export function firstLine(markdown: string): string {
  for (const line of markdown.split('\n')) {
    const plain = line
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_`~]+/g, '')
      .trim()
    if (plain) return plain
  }
  return ''
}

export interface WaitingThing {
  // The message that asks; also the key of its card.
  id: string
  item: Item
  approval: boolean
  who: string
  agentId: string | null
  title: string
  // Who asks, and in which task or for what.
  sub: string
  at: string
}

// What waits for the person, as the rows on top of the left side say it.
export function waitingThing(item: Item, taskOf: (taskId: string) => { number: number; title: string } | undefined): WaitingThing {
  const { message } = item
  const approval = message.question?.kind === 'permission'
  const who = partyName(message.from)
  const task = message.task ? taskOf(message.task.taskId) : undefined
  const asker = task ? text.waiting.inTask(who, task.number) : who
  const asked = approval ? readApproval(message.preview) : null
  return {
    id: message.id,
    item,
    approval,
    who,
    agentId: message.from.kind === 'agent' ? (message.from.id ?? null) : null,
    title: asked ? (asked.kind ? text.waiting.wants[asked.kind] : text.waiting.kinds.approval) : firstLine(message.preview) || text.waiting.kinds.question,
    sub: asked?.title ? text.waiting.from(asker, firstLine(asked.kind === 'command' ? withoutRun(asked.title) : asked.title)) : task ? text.ask.inTask(who, task.number, task.title) : who,
    at: message.createdAt,
  }
}
