import type { Schemas } from '@/api/client'
import { reasonText } from '@/features/tasks/task-reason'
import { t } from '@/i18n'

type Agent = Schemas['AgentListItem']
type Task = Schemas['TaskSummary']
type PendingItem = Schemas['InboxPending']['questions'][number]

const text = t.leftSide

// What a row's status is. One color, one meaning: wait is amber, busy blue, fresh green, failed red; the others are quiet.
export type RowTone = 'wait' | 'busy' | 'failed' | 'fresh' | 'background' | 'sleep' | 'rest'

export interface RowState {
  tone: RowTone
  // The time shown at the right, or null when there is none (or a spinner stands there).
  at: string | null
  line: string
}

// A message to the person that is no question: it makes the row of its Agent or task green.
export type UnreadNote = { at: string; preview: string }

// The one reason the server words itself (restartedText in internal/server/store); the others come from the CLIs, as they are.
const RESTARTED = 'The server restarted before the reply ended.'

function lastLine({ state, text: said }: Agent['activity']): string {
  if (state === 'failed') return said === RESTARTED ? text.line.restarted : text.line.failed(said)
  if (state === 'done') return said ?? text.line.done
  return text.line.never
}

// The status of an Agent's row and its line: the first that is true of waits for the person, works, went wrong and not seen, finished
// and not seen (or wrote to the person), background work, asleep, and else its last reply.
export function agentRowState(agent: Agent, unread?: UnreadNote): RowState {
  const { activity } = agent
  const { task } = activity
  if (activity.state === 'waiting') {
    const approval = activity.kind === 'approval'
    const line = task
      ? (approval ? text.line.approvalInTask : text.line.questionInTask)(task.number)
      : approval
        ? text.line.approval
        : text.line.question
    return { tone: 'wait', at: activity.at, line }
  }
  if (activity.state === 'busy' || agent.busy) {
    const doing = activity.state === 'busy' ? activity.text : null
    const line =
      activity.state === 'busy' && task ? text.line.inTask(task.number, task.stepTitle) : doing ? (activity.kind === 'command' ? text.line.command : text.line.tool)(doing) : text.line.thinking
    return { tone: 'busy', at: null, line }
  }
  if (activity.state === 'failed' && activity.unseen) return { tone: 'failed', at: activity.at, line: lastLine(activity) }
  if (activity.state === 'done' && activity.unseen) return { tone: 'fresh', at: activity.at, line: lastLine(activity) }
  if (unread) return { tone: 'fresh', at: unread.at, line: unread.preview }
  if (agent.backgroundTaskCount > 0) return { tone: 'background', at: null, line: lastLine(activity) }
  if (agent.sleep?.state === 'sleeping') return { tone: 'sleep', at: null, line: agent.sleep.wakeAt ? text.line.sleeping(agent.sleep.wakeAt) : text.status.sleep }
  return { tone: 'rest', at: activity.at, line: lastLine(activity) }
}

export interface TaskRowState extends RowState {
  tone: 'wait' | 'busy' | 'failed' | 'fresh' | 'rest'
}

// The status of a task's row and who does which step. nameOf: an Agent's name, when its list is loaded. asks: a question or an
// approval of the task waits for the person.
export function taskRowState(task: Task, nameOf: (agentId: string) => string | undefined, asks: boolean, unread?: UnreadNote): TaskRowState {
  const at = task.createdAt
  const step = task.currentNodes.length === 1 ? task.currentNodes[0].stepTitle : (task.currentStepTitle ?? '')
  if (task.status === 'blocked') return { tone: 'failed', at, line: reasonText(task) ?? text.task.blocked }
  if (asks) return { tone: 'wait', at, line: text.task.waitsAt(step) }
  if (task.status === 'waiting') return { tone: 'rest', at, line: text.task.waits(step) }
  const working = (): string => {
    if (task.status === 'preparing') return text.task.preparing
    if (task.currentNodes.length > 1) return text.task.several(task.currentNodes.length)
    const agentId = task.currentNodes[0]?.agentId ?? task.currentAgentId
    const who = agentId ? nameOf(agentId) : undefined
    return step ? (who ? text.task.doing(who, step) : text.task.doingStep(step)) : text.task.preparing
  }
  return { tone: unread ? 'fresh' : 'busy', at, line: working() }
}

// The tone of a task where nothing else is known of it (search): done ones are quiet.
export const taskTone = ({ status }: Pick<Task, 'status'>): TaskRowState['tone'] => (status === 'blocked' ? 'failed' : status === 'preparing' || status === 'running' ? 'busy' : 'rest')

export const MAX_RING_PIECES = 12

export interface RingPiece {
  state: 'done' | 'current' | 'todo'
  dash: string
  offset: string
}

// The pieces of a task's ring, one per step, on a circle of radius r with a gap between them; more than 12 steps (or none known) give
// one plain ring.
export function ringPieces(steps: Task['steps'], r = 12.5, gap = 3): RingPiece[] {
  const round = 2 * Math.PI * r
  if (steps.length === 0 || steps.length > MAX_RING_PIECES) return [{ state: 'current', dash: `${round.toFixed(2)} 0`, offset: '0' }]
  const between = steps.length > 1 ? gap : 0
  const piece = round / steps.length
  return steps.map(({ state }, index) => ({
    state,
    dash: `${(piece - between).toFixed(2)} ${round.toFixed(2)}`,
    offset: (-index * piece - between / 2).toFixed(2),
  }))
}

// Unread messages that are no questions, by Agent (its conversation) and by task, the newest of each; and how many came from outside
// (plugins, external identities, the platform), which have no row here.
export function unreadNotes(unread: readonly PendingItem[]) {
  const agents = new Map<string, UnreadNote>()
  const tasks = new Map<string, UnreadNote>()
  let outside = 0
  for (const { message } of unread) {
    const [map, key] = message.task ? [tasks, message.task.taskId] : message.from.kind === 'agent' && message.from.id ? [agents, message.from.id] : [null, '']
    if (!map) {
      outside++
      continue
    }
    const known = map.get(key)
    if (!known || known.at < message.createdAt) map.set(key, { at: message.createdAt, preview: message.preview })
  }
  return { agents, tasks, outside }
}
