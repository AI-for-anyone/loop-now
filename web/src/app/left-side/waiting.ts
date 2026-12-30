import type { Schemas } from '@/api/client'
import { tasksPath } from '@/api/tasks'
import { agentPageOf } from '@/features/agents/agent-pages'
import { partyName } from '@/features/inbox/participants'
import { withoutRun } from '@/features/permissions/approval-words'
import { t } from '@/i18n'

type Item = Schemas['InboxPendingItem']
type Kind = Schemas['PermissionRequest']['kind']

const text = t.leftSide

// The server's text of an approval question starts with "Permission request (in a reply, file change): <title>". Only the kind and
// the title are taken from it; the sentence itself is for the Agents and is never shown.
const approvalText = /^Permission request \([^,)]*(?:, ([^)]*))?\): ([^\n]*)/
const kinds: readonly Kind[] = ['command', 'file_change', 'tool', 'network', 'other', 'manage', 'question']

function readApproval(preview: string): { kind: Kind | null; title: string | null } {
  const match = approvalText.exec(preview)
  if (!match) return { kind: null, title: null }
  const kind = match[1]?.trim().replaceAll(' ', '_')
  return { kind: kinds.find((known) => known === kind) ?? null, title: match[2].trim() || null }
}

// One line without its Markdown marks. Names, paths and code keep their own characters: `task_name`, ~/folder.
function withoutMarks(line: string): string {
  return line
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .split(/(`+[^`]+`+)/)
    .map((part, index) =>
      index % 2 === 1
        ? part.replace(/^`+|`+$/g, '')
        : part.replace(/\*+|~~+|`+/g, '').replace(/(^|[\s("'“（])(_{1,3})(\S|\S.*?\S)\2(?![\p{L}\p{N}_])/gu, '$1$3'),
    )
    .join('')
    .trim()
}

// A fence of a code block, or a line drawn across.
const markOnly = /^\s*(?:```.*|~~~.*|([-*_])\s*(?:\1\s*){2,})$/

// The first line of a message without its Markdown marks.
export function firstLine(markdown: string): string {
  for (const line of markdown.split('\n')) {
    const plain = markOnly.test(line) ? '' : withoutMarks(line)
    if (plain) return plain
  }
  return ''
}

export interface WaitingThing {
  // The message that asks; also the key of its card.
  id: string
  item: Item
  // An approval and a question hold their Agent up; a message asks nothing and is only to be read.
  kind: 'approval' | 'question' | 'message'
  who: string
  agentId: string | null
  title: string
  // Who asks, and in which task or for what; who wrote, and in which task.
  sub: string
  // The task a message was written in, for its row, which keeps the name and the words apart.
  inTask: string | null
  at: string
}

type TaskName = Pick<Schemas['TaskSummary'], 'number' | 'title'>

// What waits for the person, as the rows on top of the left side say it.
export function waitingThing(item: Item, taskOf: (taskId: string) => TaskName | undefined, listedAs: 'question' | 'message' = 'question'): WaitingThing {
  const { message } = item
  const who = partyName(message.from)
  const task = message.task ? taskOf(message.task.taskId) : undefined
  const common = { id: message.id, item, who, agentId: message.from.kind === 'agent' ? (message.from.id ?? null) : null, at: message.createdAt }
  if (listedAs === 'message') {
    const inTask = task ? text.task.label(task.number, task.title) : null
    return { ...common, kind: 'message', title: firstLine(message.preview) || text.waiting.kinds.message, sub: text.waiting.wrote(who, inTask), inTask }
  }
  const asked = message.question?.kind === 'permission' ? readApproval(message.preview) : null
  if (asked?.kind === 'question') {
    return { ...common, kind: 'question', title: firstLine(asked.title ?? '') || text.waiting.kinds.question, sub: task ? text.ask.inTask(who, task.number, task.title) : who, inTask: null }
  }
  const asker = task ? text.waiting.inTask(who, task.number) : who
  return {
    ...common,
    kind: asked ? 'approval' : 'question',
    title: asked ? (asked.kind ? text.waiting.wants[asked.kind] : text.waiting.kinds.approval) : firstLine(message.preview) || text.waiting.kinds.question,
    sub: asked?.title ? text.waiting.from(asker, firstLine(asked.kind === 'command' ? withoutRun(asked.title) : asked.title)) : task ? text.ask.inTask(who, task.number, task.title) : who,
    inTask: null,
  }
}

// Where a thing belongs: the step of its task, the Agent's conversation, or the outside identity's page. Null where there is none to
// open (a plugin, the platform, a deleted Agent).
export function placeOf({ message, projectId }: Item, projects: readonly Schemas['Project'][]): string | null {
  const { from, task } = message
  if (task) {
    const project = projects.find(({ id }) => id === projectId)
    return project ? `${tasksPath(project.name)}/${task.taskId}${task.nodeRunId ? `?${new URLSearchParams({ record: task.nodeRunId })}` : ''}` : null
  }
  if (!from.id) return null
  return from.kind === 'agent' ? (from.deleted ? null : `/agents/${from.id}/chat`) : from.kind === 'external' ? `/identities/${from.id}` : null
}

// Whether the page at this address is the one a message stands on, where it is marked read once it comes into view.
export function standsOn({ from, task }: Item['message'], pathname: string): boolean {
  if (task) return pathname.split('/').includes(task.taskId)
  if (!from.id) return false
  if (from.kind === 'external') return pathname.startsWith(`/identities/${from.id}`)
  const page = agentPageOf(pathname)
  return page !== null && page.agentId === from.id && (page.page === null || page.page === 'chat')
}
