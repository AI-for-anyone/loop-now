import type { Schemas } from '@/api/client'

type Kind = Schemas['PermissionRequest']['kind']

// The server's text of an approval question starts with "Permission request (in a reply, file change): <title>". Only the kind and
// the title are taken from it; the sentence itself is for the Agents and is never shown.
const approvalText = /^Permission request \([^,)]*(?:, ([^)]*))?\): ([^\n]*)/
const kinds: readonly Kind[] = ['command', 'file_change', 'tool', 'network', 'other', 'manage', 'question']

export function readApproval(preview: string): { kind: Kind | null; title: string | null } {
  const match = approvalText.exec(preview)
  if (!match) return { kind: null, title: null }
  const kind = match[1]?.trim().replaceAll(' ', '_')
  return { kind: kinds.find((known) => known === kind) ?? null, title: match[2].trim() || null }
}

type Message = Pick<Schemas['InboxPendingItem']['message'], 'question' | 'preview'>

export function runtimeQuestionTitle(message: Message) {
  if (message.question?.kind !== 'permission') return null
  const request = readApproval(message.preview)
  return request.kind === 'question' ? request.title ?? '' : null
}

export function isOpenApproval(message: Message) {
  return message.question?.kind === 'permission' && message.question.state === 'open' && runtimeQuestionTitle(message) === null
}
