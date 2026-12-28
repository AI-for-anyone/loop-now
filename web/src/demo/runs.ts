import type { Schemas } from '@/api/client'
import { publish } from './bus'
import { sample } from './i18n'
import { agentOverview, agents, ids, makeRun, newId, now, pendingQuestions, queueItems, type AgentState } from './world'

// The replies of the demo: a message sent to an Agent gets a canned answer, written out bit by bit as a real reply would be
// (run.updated, run.tool, run.text, run.ended on the Agent's stream), and answering builder's approval finishes the reply
// it was waiting in. Nothing runs anywhere.

const STEP_MS = 45
const CHUNK = 14

// The canned answer to a message: a few topics by keyword, otherwise a reply that quotes the message.
export function cannedReply(text: string): string {
  const said = text.trim().toLowerCase()
  const r = sample.replies
  if (/what can|can you|help|abilit|能做|能干|会什么|做什么|干什么|帮我/.test(said)) return r.abilities
  if (/approv|permission|批准|审批|权限/.test(said)) return r.approval
  if (/task|flow|workflow|任务|流程/.test(said)) return r.task
  if (/^(hi|hello|hey)\b|你好|您好|嗨|哈喽/.test(said)) return r.hello
  const quoted = Array.from(text.trim().replace(/\s+/g, ' ')).slice(0, 80).join('')
  return r.fallback(quoted)
}

function agentStream(state: AgentState) {
  return `agent:${state.agent.id}`
}

function publishStatus(state: AgentState) {
  const agent = agentOverview(state)
  for (const stream of ['overview', `overview:project:${ids.project}`]) publish(stream, 'agent.status', { agent })
}

function publishQueue(state: AgentState) {
  publish(agentStream(state), 'queue.updated', { queuedRuns: state.queue.map((item) => item.run), items: queueItems(state) })
}

function chunks(text: string): string[] {
  const chars = Array.from(text)
  const out: string[] = []
  for (let i = 0; i < chars.length; i += CHUNK) out.push(chars.slice(i, i + CHUNK).join(''))
  return out
}

// Writes text into the run in progress, then calls done.
function stream(state: AgentState, run: Schemas['Run'], text: string, done: () => void) {
  const pieces = chunks(text)
  let index = 0
  const step = () => {
    if (state.current?.id !== run.id) return
    if (index >= pieces.length) {
      done()
      return
    }
    const delta = pieces[index++]
    state.currentText += delta
    publish(agentStream(state), 'run.text', { runId: run.id, delta })
    setTimeout(step, STEP_MS)
  }
  step()
}

function setTool(state: AgentState, run: Schemas['Run'], tool: Schemas['ToolEvent']) {
  const tools = run.tools.filter((item) => item.toolCallId !== tool.toolCallId)
  run.tools = [...tools, tool]
  publish(agentStream(state), 'run.tool', { runId: run.id, ...tool })
}

function finish(state: AgentState, run: Schemas['Run'], status: Schemas['RunStatus'] = 'completed') {
  const text = state.currentText
  const words = Array.from(text).length
  Object.assign(run, {
    status,
    endReason: status === 'interrupted' ? 'user_stopped' : null,
    endedAt: now(),
    usage: { calls: 2, input: 9_000 + words * 3, output: words * 2, cacheRead: 36_000, cacheWrite: 0, total: 45_000 + words * 5 },
    usageReported: true,
  } satisfies Partial<Schemas['Run']>)
  const message: Schemas['Message'] = { id: newId(), role: 'assistant', origin: 'console', text, createdAt: now(), sessionEpoch: 1, run }
  state.messages.push(message)
  state.current = null
  state.currentText = ''
  state.lastRun = run
  state.agent.busy = false
  publish(agentStream(state), 'run.ended', { run, message })
  publishStatus(state)
  const next = state.queue.shift()
  if (next) {
    publishQueue(state)
    setTimeout(() => reply(state, next.run, next.text), 400)
  }
}

// Starts the canned reply to text in run.
function reply(state: AgentState, run: Schemas['Run'], text: string) {
  Object.assign(run, { status: 'running', startedAt: now(), runningAt: now() } satisfies Partial<Schemas['Run']>)
  state.current = run
  state.currentText = ''
  state.agent.busy = true
  publish(agentStream(state), 'run.updated', { run })
  publishStatus(state)
  const tool: Schemas['ToolEvent'] = { toolCallId: `demo-tool-${newId().slice(-6)}`, toolName: sample.replies.readTool, state: 'started', at: now() }
  setTimeout(() => {
    if (state.current?.id !== run.id) return
    setTool(state, run, tool)
    setTimeout(() => {
      if (state.current?.id !== run.id) return
      setTool(state, run, { ...tool, state: 'succeeded', at: now() })
      stream(state, run, cannedReply(text), () => finish(state, run))
    }, 700)
  }, 500)
}

// POST /agents/{agentId}/messages: the message is kept in the conversation and answered at once, or after the reply in
// progress (and any queued before it) when the Agent is busy.
export function sendMessage(state: AgentState, text: string): Schemas['SendMessageResult'] {
  const busy = state.current !== null
  const run = makeRun({ status: 'queued', whenBusy: busy ? 'queue' : null, startedAt: null, runningAt: null, endedAt: null, usageReported: false })
  const message: Schemas['Message'] = { id: newId(), role: 'user', origin: 'console', text, createdAt: now(), sessionEpoch: 1, run }
  state.messages.push(message)
  publish(agentStream(state), 'message.created', { message })
  if (busy) {
    state.queue.push({ run, text })
    publishQueue(state)
    publishStatus(state)
  } else {
    setTimeout(() => reply(state, run, text), 150)
  }
  return { message, run }
}

// POST /agents/{agentId}/runs/{runId}/stop: the reply ends where it is.
export function stopRun(state: AgentState, runId: string): Schemas['Run'] | null {
  const run = state.current
  if (!run || run.id !== runId) return null
  if (state.permissionRequests.length > 0) {
    state.permissionRequests = []
    publish(agentStream(state), 'permission_requests.updated', { requests: [] })
  }
  finish(state, run, 'interrupted')
  return run
}

// POST /permission-requests/{id}/answer: the waiting command "runs" (approve) or is refused (reject), and the reply
// that asked goes on to its end.
export function answerPermission(id: string, answer: Schemas['PermissionAnswer']): Schemas['PermissionRequest'] | null {
  for (const state of agents.values()) {
    const request = state.permissionRequests.find((item) => item.id === id)
    if (!request) continue
    const approved = answer.decision !== 'reject'
    const answered: Schemas['PermissionRequest'] = { ...request, state: approved ? 'approved' : 'rejected', answeredAt: now(), answeredVia: 'this_computer', reason: answer.reason ?? null }
    const asked = pendingQuestions().questions.find(({ message }) => message.id === id)?.message
    state.permissionRequests = state.permissionRequests.filter((item) => item.id !== id)
    publish(agentStream(state), 'permission_requests.updated', { requests: state.permissionRequests })
    publishStatus(state)
    if (asked) publish('inbox', 'inbox.question.updated', { message: asked, unreadTotal: 0 })
    const run = state.current
    if (run && run.id === request.runId) {
      const pending = run.tools.find((tool) => tool.state === 'started')
      setTimeout(() => {
        if (state.current?.id !== run.id) return
        if (pending) setTool(state, run, { ...pending, state: approved ? 'succeeded' : 'failed', at: now() })
        stream(state, run, approved ? sample.builder.approved : sample.builder.rejected, () => finish(state, run))
      }, approved ? 900 : 300)
    }
    return answered
  }
  return null
}

export const pendingRequest = (id: string) => [...agents.values()].some((state) => state.permissionRequests.some((item) => item.id === id))
