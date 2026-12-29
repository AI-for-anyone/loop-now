import type { Schemas } from '@/api/client'
import { reasonText } from '@/features/tasks/task-reason'
import { t } from '@/i18n'

type Agent = Schemas['AgentListItem']
type Task = Schemas['TaskSummary']
type PendingItem = Schemas['InboxPending']['questions'][number]

const text = t.leftSide

// What a row's status is. One color, one meaning: wait is amber, busy blue, failed red; the others are quiet.
export type RowTone = 'wait' | 'busy' | 'failed' | 'fresh' | 'background' | 'sleep' | 'rest'

export interface RowState {
  tone: RowTone
  // Since when, for the words of the status; null when there is no time to tell.
  at: string | null
  line: string
}

// A message to the person that is no question: it marks the row of its Agent or task as new.
export type UnreadNote = { at: string; preview: string }

// The one reason the server words itself (restartedText in internal/server/store); the others come from the CLIs, as they are.
const RESTARTED = 'The server restarted before the reply ended.'

function lastLine({ state, text: said }: Agent['activity']): string {
  if (state === 'failed') return said === RESTARTED ? text.line.restarted : text.line.failed(said)
  if (state === 'done') return said ?? text.line.done
  return text.line.never
}

// The status of an Agent's row and its line, both about its own conversation (taskLines says what it does in tasks): the first that is
// true of waits for the person, works, went wrong and not seen, finished and not seen (or wrote to the person), background work, asleep,
// and else its last reply.
export function agentRowState(agent: Agent, unread?: UnreadNote): RowState {
  const { activity } = agent
  if (activity.state === 'waiting') return { tone: 'wait', at: activity.at, line: activity.kind === 'approval' ? text.line.approval : text.line.question }
  if (activity.state === 'busy' || agent.busy) {
    const doing = activity.state === 'busy' ? activity.text : null
    return { tone: 'busy', at: null, line: doing ? (activity.kind === 'command' ? text.line.command : text.line.tool)(doing) : text.line.thinking }
  }
  if (activity.state === 'failed' && activity.unseen) return { tone: 'failed', at: activity.at, line: lastLine(activity) }
  if (activity.state === 'done' && activity.unseen) return { tone: 'fresh', at: activity.at, line: lastLine(activity) }
  if (unread) return { tone: 'fresh', at: unread.at, line: unread.preview }
  if (agent.backgroundTaskCount > 0) return { tone: 'background', at: null, line: lastLine(activity) }
  if (agent.sleep?.state === 'sleeping') return { tone: 'sleep', at: null, line: agent.sleep.wakeAt ? text.line.sleeping(agent.sleep.wakeAt) : text.status.sleep }
  return { tone: 'rest', at: activity.at, line: lastLine(activity) }
}

// What an Agent does in tasks, a line for each. Its row shows nothing of it, the rows of the tasks do; these lines are for the row's
// tooltip and its name for screen readers.
export const taskLines = ({ taskSteps }: Pick<Agent, 'taskSteps'>): string[] =>
  taskSteps.map(({ number, stepTitle, waiting }) => (waiting ? text.line.waitsInTask : text.line.inTask)(number, stepTitle))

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

// The tasks a question or an approval of waits for the person.
export const askingTasks = (questions: readonly PendingItem[]): ReadonlySet<string> => new Set(questions.flatMap(({ message }) => (message.task ? [message.task.taskId] : [])))

// Unread messages that are no questions, by Agent (its conversation) and by task, the newest of each. What came from outside
// (plugins, external identities, the platform) has no row there; it stands with what waits for the person.
export function unreadNotes(unread: readonly PendingItem[]) {
  const agents = new Map<string, UnreadNote>()
  const tasks = new Map<string, UnreadNote>()
  for (const { message } of unread) {
    const [map, key] = message.task ? [tasks, message.task.taskId] : message.from.kind === 'agent' && message.from.id ? [agents, message.from.id] : [null, '']
    if (!map) continue
    const known = map.get(key)
    if (!known || known.at < message.createdAt) map.set(key, { at: message.createdAt, preview: message.preview })
  }
  return { agents, tasks }
}
