import type { Schemas } from '@/api/client'
import { sample } from './i18n'

// The demo's sample world, kept in the page: one computer, one project (notes-app) with two Agents, builder (Claude Code)
// and reviewer (Codex), builder's conversation with a reply waiting for an approval, and task #7 in review. Times are
// relative to when the page opened, so it reads as happening now. Nothing here is saved: a reload starts over.

type Run = Schemas['Run']
type Message = Schemas['Message']

export const ids = {
  organization: '0d3e0000-0000-4000-8000-000000000001',
  project: '0d3e0000-0000-4000-8000-000000000002',
  builder: '0d3e0000-0000-4000-8000-000000000011',
  reviewer: '0d3e0000-0000-4000-8000-000000000012',
  approval: '0d3e0000-0000-4000-8000-000000000021',
  task: '0d3e0000-0000-4000-8000-000000000031',
  doneTask: '0d3e0000-0000-4000-8000-000000000032',
  buildNode: '0d3e0000-0000-4000-8000-000000000041',
  reviewNode: '0d3e0000-0000-4000-8000-000000000042',
  doneNode: '0d3e0000-0000-4000-8000-000000000043',
  builderRuntime: '0d3e0000-0000-4000-8000-000000000051',
  reviewerRuntime: '0d3e0000-0000-4000-8000-000000000052',
}

export const PROJECT_NAME = 'notes-app'
export const DEMO_VERSION = '0.5.0-demo'

let counter = 0x1000
// A fresh id in the shape of a UUID (the console only compares them and puts them in addresses).
export function newId(): string {
  counter += 1
  return `0d3e0000-0000-4000-8000-${counter.toString(16).padStart(12, '0')}`
}

const opened = Date.now()
export const ago = (minutes: number) => new Date(opened - minutes * 60_000).toISOString()
export const now = () => new Date().toISOString()

const noUsage = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }

export function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: newId(),
    status: 'completed',
    phase: null,
    endReason: null,
    errorCode: null,
    errorMessage: null,
    configVersion: 1,
    whenBusy: null,
    queuedAt: now(),
    startedAt: now(),
    runningAt: now(),
    abortRequestedAt: null,
    endedAt: now(),
    tools: [],
    backgroundTasks: [],
    usage: noUsage,
    model: null,
    selection: null,
    usageReported: true,
    ...overrides,
  }
}

const usage = (input: number, output: number) => ({ calls: 3, input, output, cacheRead: input * 4, cacheWrite: 0, total: input * 5 + output })

function toolEvents(names: string[], at: string, state: Schemas['ToolState'] = 'succeeded'): Schemas['ToolEvent'][] {
  return names.map((toolName, index) => ({ toolCallId: `demo-tool-${newId().slice(-6)}-${index}`, toolName, state, at }))
}

function turn(ask: string, reply: string, minutesAgo: number, tools: string[], tokens: [number, number]): Message[] {
  const at = ago(minutesAgo)
  const endedAt = ago(minutesAgo - 2)
  const run = makeRun({ queuedAt: at, startedAt: at, runningAt: at, endedAt, tools: toolEvents(tools, at), usage: usage(...tokens) })
  return [
    { id: newId(), role: 'user', origin: 'console', text: ask, createdAt: at, sessionEpoch: 1, run },
    { id: newId(), role: 'assistant', origin: 'console', text: reply, createdAt: endedAt, sessionEpoch: 1, run },
  ]
}

export interface AgentState {
  agent: Schemas['Agent']
  messages: Message[]
  // The run in progress, and the text it has written so far.
  current: Run | null
  currentText: string
  permissionRequests: Schemas['PermissionRequest'][]
  // Messages sent while a reply was in progress, answered one after another.
  queue: { run: Run; text: string }[]
  lastRun: Run | null
}

function makeAgent(id: string, name: string, runtime: Schemas['AgentRuntime'], model: Schemas['ModelRef'], prompt: string, isManager: boolean): Schemas['Agent'] {
  return {
    id,
    scope: 'project',
    projectId: ids.project,
    isManager,
    name,
    address: `${PROJECT_NAME}/${name}`,
    model,
    runtime,
    prompt,
    promptVersion: 1,
    configVersion: 1,
    workingDirectory: null,
    useLocalConfig: false,
    chromeAccess: false,
    permissionMode: 'supervised',
    importedFrom: null,
    busy: false,
    backgroundTaskCount: 0,
    session: { state: 'active', epoch: 1 },
    clis: [],
    createdAt: ago(60 * 24 * 3),
    updatedAt: ago(60 * 24 * 3),
  }
}

function builderState(): AgentState {
  const agent = makeAgent(ids.builder, 'builder', 'claude-code', { provider: 'claude-code', modelId: 'opus' }, sample.builderPrompt, true)
  const messages = turn(sample.builder.ask1, sample.builder.reply1, 58, ['Read', 'Read', 'Edit', 'Write', 'Bash'], [18_400, 2_350])
  const askedAt = ago(3)
  const current = makeRun({
    status: 'running',
    queuedAt: askedAt,
    startedAt: askedAt,
    runningAt: askedAt,
    endedAt: null,
    usageReported: false,
    tools: [...toolEvents(['Read', 'Edit'], askedAt), { toolCallId: 'demo-tool-install', toolName: 'Bash', state: 'started', at: ago(1) }],
  })
  messages.push({ id: newId(), role: 'user', origin: 'console', text: sample.builder.ask2, createdAt: askedAt, sessionEpoch: 1, run: current })
  agent.busy = true
  return {
    agent,
    messages,
    current,
    currentText: sample.builder.working,
    permissionRequests: [
      {
        id: ids.approval,
        agentId: ids.builder,
        runId: current.id,
        taskId: null,
        nodeRunId: null,
        runtime: 'claude-code',
        kind: 'command',
        title: sample.builder.approvalTitle,
        detail: sample.builder.approvalDetail,
        createdAt: ago(1),
        state: 'pending',
        answeredAt: null,
        answeredVia: null,
        reason: null,
        browser: null,
        manage: null,
      },
    ],
    queue: [],
    lastRun: messages[1].run,
  }
}

function reviewerState(): AgentState {
  const agent = makeAgent(ids.reviewer, 'reviewer', 'codex', { provider: 'codex-cli', modelId: 'gpt-5.5-codex' }, sample.reviewerPrompt, false)
  const messages = turn(sample.reviewer.ask1, sample.reviewer.reply1, 70, [], [3_100, 240])
  return { agent, messages, current: null, currentText: '', permissionRequests: [], queue: [], lastRun: messages[1].run }
}

export const agents = new Map<string, AgentState>([
  [ids.builder, builderState()],
  [ids.reviewer, reviewerState()],
])

export const context: Schemas['Context'] = {
  organization: { id: ids.organization, name: 'demo' },
  project: { id: ids.project, organizationId: ids.organization, name: PROJECT_NAME },
  limits: {
    maxUploadFile: 10 * 1024 * 1024,
    maxFolderUpload: 1024 * 1024 * 1024,
    maxMessage: 64 * 1024,
    maxInboxMessage: 64 * 1024,
    maxSkillArchive: 20 * 1024 * 1024,
    maxSkillEntries: 500,
    maxCredential: 64 * 1024,
    textEdit: { maxBytes: 20 << 20, extensions: ['.md', '.txt'] },
    drawing: { maxBytes: 20 * 1024 * 1024, maxFileBytes: 4 * 1024 * 1024, maxElements: 10_000 },
  },
  pathPicker: false,
  door: 'local',
}

export const project: Schemas['Project'] = {
  id: ids.project,
  organizationId: ids.organization,
  name: PROJECT_NAME,
  isDefault: true,
  managerAgentId: ids.builder,
  agentCount: 2,
  firstAgentIds: [ids.builder, ids.reviewer],
  createdAt: ago(60 * 24 * 3),
  updatedAt: ago(60 * 24 * 3),
}

export function agentStatus(state: AgentState): Schemas['AgentStatus'] {
  return {
    sleep: null,
    sleepRevision: 0,
    agentId: state.agent.id,
    busy: state.current !== null,
    currentRun: state.current,
    queued: { interrupt: 0, normal: state.queue.length },
    processState: state.current ? 'busy' : 'idle',
    processPid: 4242,
    processStartedAt: ago(60),
    session: state.agent.session,
    backgroundTasks: [],
    restartOnNextMessage: false,
    permissionRequests: state.permissionRequests,
  }
}

// What the Agent does or did in its conversation, as its row on the left side says it.
function agentActivity(state: AgentState): Schemas['AgentActivity'] {
  const none = { kind: null, at: null, text: null, runId: null, unseen: false }
  const request = state.permissionRequests[0]
  if (request) return { ...none, state: 'waiting', kind: 'approval', at: request.createdAt, text: request.title, runId: request.runId }
  if (state.current) return { ...none, state: 'busy', at: state.current.startedAt, runId: state.current.id }
  const last = state.messages.findLast(({ role }) => role === 'assistant')
  if (!last) return { ...none, state: 'none' }
  const line = last.text.split('\n').find((part) => part.trim())?.replace(/[*`#]/g, '').trim() ?? ''
  return { ...none, state: 'done', at: last.run.endedAt, text: line.slice(0, 160) || null, runId: last.run.id }
}

const agentTaskSteps = (agentId: string): Schemas['AgentTaskStep'][] =>
  [...tasks.values()].flatMap(({ task }) =>
    task.status === 'running'
      ? task.currentNodes.filter((node) => node.agentId === agentId).map(({ stepTitle }) => ({ taskId: task.id, number: task.number, title: task.title, stepTitle, waiting: false }))
      : [],
  )

// The approval builder waits for, as the question the server sends the person about it.
export function pendingQuestions(): Schemas['InboxPending'] {
  const asking = [...agents.values()].flatMap(({ agent, permissionRequests }) => permissionRequests.map((request) => ({ agent, request })))
  return {
    questions: asking.map(({ agent, request }) => ({
      projectId: agent.projectId,
      message: {
        id: request.id,
        threadId: request.id,
        inReplyTo: null,
        from: { kind: 'agent', id: agent.id, address: agent.address, name: agent.name, deleted: false, pluginId: null, channelId: null },
        to: { kind: 'console', id: null, address: '@console', name: 'Console', deleted: false, pluginId: null, channelId: null },
        preview: `Permission request (in a reply, command): ${request.title}`,
        whenBusy: null,
        createdAt: request.createdAt,
        readAt: null,
        cancelledAt: null,
        question: { kind: 'permission', permissionRequestId: request.id, options: [], expiresAt: new Date(opened + 24 * 60 * 60_000).toISOString(), state: 'open', answer: null },
        task: null,
      },
    })),
    unread: [],
    byAgent: asking.map(({ agent }) => ({ agentId: agent.id, projectId: agent.projectId, questions: 1, unread: 0 })),
    byTask: [],
  }
}

export function agentListItem(state: AgentState): Schemas['AgentListItem'] {
  const { agent } = state
  return {
    sleep: null,
    sleepRevision: 0,
    id: agent.id,
    scope: agent.scope,
    projectId: agent.projectId,
    isManager: agent.isManager,
    name: agent.name,
    address: agent.address,
    model: agent.model,
    runtime: agent.runtime,
    configVersion: agent.configVersion,
    busy: state.current !== null,
    backgroundTaskCount: 0,
    activity: agentActivity(state),
    taskSteps: agentTaskSteps(agent.id),
    sessionState: agent.session.state,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
  }
}

export function agentOverview(state: AgentState): Schemas['AgentOverview'] {
  return {
    agentId: state.agent.id,
    scope: state.agent.scope,
    projectId: state.agent.projectId,
    name: state.agent.name,
    model: state.agent.model,
    status: agentStatus(state),
    lastRun: state.lastRun,
    lastProcessExit: null,
  }
}

export function queueItems(state: AgentState): Schemas['QueueItem'][] {
  return state.queue.map(({ run, text }) => ({
    kind: 'run',
    runId: run.id,
    messageId: null,
    from: { kind: 'console', id: null, address: '@console', name: 'Console', deleted: false, pluginId: null, channelId: null },
    text,
    images: [],
    whenBusy: 'queue',
    queuedAt: run.queuedAt,
  }))
}

// Task #7, in review: builder built it, reviewer is reading it now; and #6, done.
const taskLink = (id: string) => `/p/${PROJECT_NAME}/tasks/${id}`

function node(overrides: Partial<Schemas['TaskNodeRun']> & Pick<Schemas['TaskNodeRun'], 'id' | 'taskId' | 'stepId' | 'agentId' | 'agentName' | 'status'>): Schemas['TaskNodeRun'] {
  return {
    branch: null,
    sleep: null,
    sleepRevision: 0,
    visit: 1,
    attempt: 1,
    runtimeId: overrides.agentId === ids.builder ? ids.builderRuntime : ids.reviewerRuntime,
    inputs: {},
    output: null,
    edgeId: null,
    reason: null,
    reasonCode: null,
    question: null,
    runIds: [],
    startedAt: null,
    endedAt: null,
    inputVersions: [],
    sessionLost: false,
    newSession: false,
    ...overrides,
  }
}

function workflow(): Schemas['TaskWorkflow'] {
  const t = sample.task
  return {
    startStepId: 'build',
    steps: [
      { id: 'build', title: t.buildTitle, description: t.buildDescription, agentId: ids.builder, inputFields: [{ name: 'goal', type: 'string', required: true }], outputFields: [{ name: 'summary', type: 'string', required: true }], inputs: { goal: { kind: 'request', field: 'goal' } } },
      { id: 'review', title: t.reviewTitle, description: t.reviewDescription, agentId: ids.reviewer, inputFields: [{ name: 'summary', type: 'string', required: true }], outputFields: [{ name: 'verdict', type: 'string', required: true }], inputs: { summary: { kind: 'node', nodeId: 'build', field: 'summary' } } },
      { id: 'pr', title: t.prTitle, description: t.prDescription, agentId: ids.builder, inputFields: [{ name: 'verdict', type: 'string', required: true }], outputFields: [{ name: 'pullRequest', type: 'string', required: true }], inputs: { verdict: { kind: 'node', nodeId: 'review', field: 'verdict' } } },
    ],
    edges: [
      { id: 'built', from: 'build', to: 'review', label: t.builtLabel },
      { id: 'failed', from: 'review', to: 'build', label: t.failedLabel, maxTraversals: 3 },
      { id: 'passed', from: 'review', to: 'pr', label: t.passedLabel },
    ],
  }
}

const buildRun = newId()
const reviewRun = newId()
const doneRun = newId()

function currentTask(): Schemas['TaskDetail'] {
  const t = sample.task
  const build = node({ id: ids.buildNode, taskId: ids.task, stepId: 'build', agentId: ids.builder, agentName: 'builder', status: 'completed', inputs: { goal: t.goal }, output: { summary: t.buildSummary }, edgeId: 'built', runIds: [buildRun], startedAt: ago(42), endedAt: ago(21) })
  const review = node({ id: ids.reviewNode, taskId: ids.task, stepId: 'review', agentId: ids.reviewer, agentName: 'reviewer', status: 'running', inputs: { summary: t.buildSummary }, inputVersions: [{ input: 'summary', nodeRunId: ids.buildNode }], runIds: [reviewRun], startedAt: ago(20) })
  return {
    sleepingInstances: [],
    task: {
      id: ids.task,
      projectId: ids.project,
      number: 7,
      title: t.title,
      status: 'running',
      currentNodeRunId: ids.reviewNode,
      currentStepId: 'review',
      currentStepTitle: t.reviewTitle,
      currentAgentId: ids.reviewer,
      currentNodes: [{ nodeRunId: ids.reviewNode, stepId: 'review', stepTitle: t.reviewTitle, agentId: ids.reviewer, branch: null }],
      steps: [{ id: 'build', state: 'done' }, { id: 'review', state: 'current' }, { id: 'pr', state: 'todo' }],
      reason: null,
      reasonCode: null,
      createdAt: ago(43),
      updatedAt: ago(20),
      endedAt: null,
      link: taskLink(ids.task),
      version: 3,
      branch: 'task/7-markdown-export',
      workspaceMode: 'git',
    },
    request: { goal: t.goal },
    workflow: workflow(),
    nodes: [build, review],
    artifacts: [],
    cleanup: 'none',
    workspace: {
      mode: 'git',
      folder: '~/projects/notes-app',
      path: `~/Library/Application Support/Loop Now/default/worktrees/${ids.task}/notes-app`,
      state: 'active',
      kept: null,
      modeNote: null,
      copy: null,
      branches: [],
      git: { repository: '~/projects/notes-app', branch: 'task/7-markdown-export', baseBranch: 'main', baseCommit: '3b7c1e9a5d2f4c8b6a0e9d7c5b3a1f2e4d6c8b0a' },
    },
  }
}

function doneTask(): Schemas['TaskDetail'] {
  const t = sample.task
  const done = node({ id: ids.doneNode, taskId: ids.doneTask, stepId: 'build', agentId: ids.builder, agentName: 'builder', status: 'completed', inputs: { goal: t.doneGoal }, output: { summary: t.doneTitle }, edgeId: null, runIds: [doneRun], startedAt: ago(60 * 26), endedAt: ago(60 * 25) })
  return {
    sleepingInstances: [],
    task: {
      id: ids.doneTask,
      projectId: ids.project,
      number: 6,
      title: t.doneTitle,
      status: 'completed',
      currentNodeRunId: null,
      currentStepId: null,
      currentStepTitle: null,
      currentAgentId: null,
      currentNodes: [],
      steps: [{ id: 'build', state: 'done' }],
      reason: null,
      reasonCode: null,
      createdAt: ago(60 * 26),
      updatedAt: ago(60 * 25),
      endedAt: ago(60 * 25),
      link: taskLink(ids.doneTask),
      version: 5,
      branch: null,
      workspaceMode: null,
    },
    request: { goal: t.doneGoal },
    workflow: { startStepId: 'build', steps: [workflow().steps[0]], edges: [] },
    nodes: [done],
    artifacts: [],
    cleanup: 'archived',
    workspace: null,
  }
}

export const tasks = new Map<string, Schemas['TaskDetail']>([
  [ids.task, currentTask()],
  [ids.doneTask, doneTask()],
])

function taskMessage(nodeRunId: string, runId: string, role: 'user' | 'assistant', text: string, minutesAgo: number, status: Schemas['TaskMessage']['status'] = 'completed'): Schemas['TaskMessage'] {
  return { id: newId(), nodeRunId, runId, role, text, origin: 'task_node', status, createdAt: ago(minutesAgo) }
}

// The runs of the task's turns, for their run logs.
export const taskRuns = new Map<string, Run>([
  [buildRun, makeRun({ id: buildRun, queuedAt: ago(42), startedAt: ago(42), runningAt: ago(42), endedAt: ago(21), tools: toolEvents(['Read', 'Edit', 'Write', 'Bash'], ago(40)), usage: usage(31_000, 4_200) })],
  [reviewRun, makeRun({ id: reviewRun, status: 'running', queuedAt: ago(20), startedAt: ago(20), runningAt: ago(20), endedAt: null, tools: toolEvents(['Read', 'Read'], ago(18)), usage: noUsage, usageReported: false })],
  [doneRun, makeRun({ id: doneRun, queuedAt: ago(60 * 26), startedAt: ago(60 * 26), runningAt: ago(60 * 26), endedAt: ago(60 * 25), tools: toolEvents(['Read', 'Edit', 'Bash'], ago(60 * 26)), usage: usage(22_000, 2_900) })],
])

export const taskMessages = new Map<string, Schemas['TaskMessage'][]>([
  [ids.buildNode, [taskMessage(ids.buildNode, buildRun, 'user', sample.task.buildMessage, 42), taskMessage(ids.buildNode, buildRun, 'assistant', sample.task.buildReply, 21)]],
  [ids.reviewNode, [taskMessage(ids.reviewNode, reviewRun, 'user', sample.task.reviewMessage, 20), taskMessage(ids.reviewNode, reviewRun, 'assistant', sample.task.reviewReply, 1, 'running')]],
  [ids.doneNode, [taskMessage(ids.doneNode, doneRun, 'user', sample.task.doneGoal, 60 * 26), taskMessage(ids.doneNode, doneRun, 'assistant', sample.task.doneTitle, 60 * 25)]],
])

export function usageRows(): Schemas['UsageRow'][] {
  return [...agents.values()].map(({ agent, messages }) => {
    const totals = messages.filter((message) => message.role === 'assistant').reduce(
      (sum, message) => ({
        calls: sum.calls + message.run.usage.calls,
        input: sum.input + message.run.usage.input,
        output: sum.output + message.run.usage.output,
        cacheRead: sum.cacheRead + message.run.usage.cacheRead,
        cacheWrite: sum.cacheWrite + message.run.usage.cacheWrite,
        total: sum.total + message.run.usage.total,
      }),
      noUsage,
    )
    return { agentId: agent.id, scope: agent.scope, projectId: agent.projectId, agentName: agent.name, agentDeleted: false, provider: agent.model.provider, model: agent.model.modelId, ...totals }
  })
}
