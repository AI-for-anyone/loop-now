import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { expect, it } from 'vitest'
import { routes } from '@/app/routes'
import { renderRoutes } from '@/test/render'
import { apiUrl, defaultProject, errorBody, projectsUrl } from '@/test/api'
import { baseHandlers } from '@/test/shell'
import { server } from '@/test/server'
import { FakeEventSource } from '@/test/fake-event-source'
import { makeForkTaskDetail, makeTaskDetail, makeTaskMessage, nodeId, taskId } from '@/test/tasks'
import { tasksPath } from '@/api/tasks'
import type { Schemas } from '@/api/client'

function setup(initial?: Schemas['TaskDetail']) {
  let detail = initial ?? makeTaskDetail(defaultProject.id, defaultProject.name)
  let message = makeTaskMessage()
  const calls: { node: string; cursor: string | null }[] = []
  server.use(...baseHandlers([]), http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })),
    http.get(apiUrl(`/projects/${defaultProject.id}/tasks`), () => HttpResponse.json({ tasks: [detail.task], nextCursor: null })),
    http.get(apiUrl(`/tasks/${taskId}/nodes/:node/message-capability`), ({ params }) => HttpResponse.json({ taskId, nodeRunId: String(params.node), agentId: detail.nodes[1].agentId, runtimeId: detail.nodes[1].runtimeId, canSend: false, reason: 'The task instance is unavailable right now', handlingHint: 'Check the current state' })),
    http.get(apiUrl(`/tasks/${taskId}`), () => HttpResponse.json(detail)),
    http.get(apiUrl(`/tasks/${taskId}/nodes/:node/messages`), ({ params, request }) => {
      const node = String(params.node); calls.push({ node, cursor: new URL(request.url).searchParams.get('cursor') })
      return HttpResponse.json({ messages: [node === nodeId ? message : makeTaskMessage(node, '历史节点回复')], nextCursor: null })
    }))
  const emit = (type: string, data: unknown, id = '1') => {
    const es = FakeEventSource.instances.find((s) => s.url.endsWith(`/tasks/${taskId}/events`))!
    act(() => es.emit(type, data, id))
  }
  const open = () => act(() => FakeEventSource.instances.forEach((es) => es.open()))
  return { get detail() { return detail }, set detail(next) { detail = next }, get message() { return message }, set message(next) { message = next }, calls, emit, open }
}
const detailPath = () => `${tasksPath(defaultProject.name)}/${taskId}`

// Older servers had no unknown_endpoint signal and answered a missing endpoint with the fixed Chinese text “接口不存在” (No such
// endpoint); that text alone marks the server as old. The other capability failures are in src/features/tasks/tasks.test.tsx.
it.each([
  [404, 'not_found', '接口不存在', true, undefined],
] as const)('capability failure %s/%s disables sending safely and keeps the draft; only a missing endpoint means an old server', async (status, code, message, unsupported, details) => {
  const env = setup(); let gets = 0
  server.use(http.get(apiUrl(`/tasks/${taskId}/nodes/:node/message-capability`), () => { gets++; return HttpResponse.json(errorBody(code, message, details ? { details: details as never } : {}), { status }) }))
  renderRoutes(routes, detailPath()); await screen.findByText('Reply from the task instance')
  const box = screen.getByRole('textbox', { name: '消息草稿' })
  await userEvent.type(box, '原节点草稿')
  expect(await screen.findByText(unsupported ? '当前服务尚未启用节点消息' : new RegExp(message))).toBeVisible()
  expect(screen.getByRole('button', { name: '发送' })).toBeDisabled()
  env.emit('node.updated', { node: env.detail.nodes[1] }, '20')
  await waitFor(() => expect(box).toHaveValue('原节点草稿'))
  if (unsupported) { await new Promise(resolve => setTimeout(resolve, 120)); expect(gets).toBe(1) }
  expect(screen.queryByText(unsupported ? `资源不存在或已删除：${message}` : '当前服务尚未启用节点消息')).not.toBeInTheDocument()
})

it('shows Chinese labels for the step prompt and conversation opt-in mark', async () => {
  const detail = makeTaskDetail(defaultProject.id, defaultProject.name)
  detail.workflow.steps[0].prompt = '### 执行说明\n\n- 先看 `PLAN.md`'
  detail.workflow.steps[0].withConversation = true
  setup(detail)
  renderRoutes(routes, detailPath())
  await screen.findByRole('heading', { level: 1, name: 'General task acceptance' })
  const user = userEvent.setup()

  const status = document.querySelector<HTMLElement>('[data-node-status]')!
  expect(within(status).getByText('带聊天记录')).toBeVisible()
  const promptRegion = within(status).getByRole('region', { name: '节点 Prompt' })
  const toggle = within(promptRegion).getByRole('button', { name: /节点 Prompt/ })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(toggle).toHaveTextContent('展开')
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(toggle).toHaveTextContent('收起')
  expect(within(promptRegion).getByRole('heading', { level: 3, name: '执行说明' })).toBeVisible()
})

it('shows Chinese labels for parallel branches, fork/join indicators and branch worktrees', async () => {
  const detail = makeForkTaskDetail(defaultProject.id, defaultProject.name)
  detail.workspace!.branches[0].merge = 'merged'
  detail.workspace!.branches[1].merge = 'conflict'
  setup(detail)
  renderRoutes(routes, detailPath())
  await screen.findByRole('heading', { level: 1, name: 'Build parallel feature' })

  expect(screen.getByRole('region', { name: '2 个分支同时进行' })).toBeVisible()
  const rail = screen.getByRole('navigation', { name: '固定流程' })
  expect(within(rail).getByText('2 步并行')).toBeVisible()
  expect(within(rail).getByText('并行分支')).toBeVisible()
  expect(within(rail).getAllByText('已到 0/2').length).toBeGreaterThanOrEqual(1)

  const workspace = screen.getByRole('region', { name: '工作区' })
  expect(within(workspace).getByText('并行分支工作区')).toBeVisible()
  expect(within(workspace).getByText('已合并')).toBeVisible()
  expect(within(workspace).getByText('合并冲突')).toBeVisible()
})

it('shows Chinese copy for a lost step session on the blocked node, retry dialog, turn error, and retried node', async () => {
  const detail = makeTaskDetail(defaultProject.id, defaultProject.name)
  detail.nodes[1] = {
    ...detail.nodes[1],
    status: 'blocked',
    sessionLost: true,
    newSession: false,
    reason: "This step's CLI session was lost: its session file, or the CLI's own record of the session, no longer exists. Retry starts the step in a new session.",
  }
  const env = setup(detail)
  env.message = { ...makeTaskMessage(), role: 'assistant', status: 'failed', text: '', errorCode: 'session_missing', errorMessage: "This step's CLI session was lost." }
  renderRoutes(routes, detailPath())
  await screen.findByRole('heading', { level: 1, name: 'General task acceptance' })
  env.open()
  const user = userEvent.setup()

  const lostNote = document.querySelector<HTMLElement>('[data-session-lost]')!
  expect(within(lostNote).getByText('这一步的 CLI 会话丢了')).toBeVisible()
  expect(within(lostNote).getByText(/重试会给这一步开一个新会话/)).toBeVisible()
  expect(within(lostNote).queryByText(/no longer exists/)).not.toBeInTheDocument()
  expect(await screen.findByText('这一步的 CLI 会话丢了。重试会开一个新会话继续这一步。')).toBeVisible()

  await user.click(screen.getByRole('button', { name: '重试当前节点' }))
  const dialog = screen.getByRole('alertdialog')
  expect(within(dialog).getByRole('heading', { name: '开新会话重试' })).toBeVisible()
  expect(within(dialog).getByText(/这一步的 CLI 会话丢了。重试会开一个新会话/)).toBeVisible()
  expect(within(dialog).getByRole('button', { name: '开新会话重试' })).toBeVisible()
  await user.click(within(dialog).getByRole('button', { name: '取消' }))

  const retriedId = '00000000-0000-7000-8000-000000000199'
  env.detail = {
    ...env.detail,
    nodes: [
      ...env.detail.nodes,
      { ...detail.nodes[1], id: retriedId, attempt: 2, status: 'running', reason: null, sessionLost: false, newSession: true },
    ],
  }
  env.emit('node.updated', { node: env.detail.nodes[2] }, '21')
  expect(await screen.findByRole('button', { name: /第 2 次访问 · 第 2 次尝试 · 新会话 · 执行中/ })).toBeVisible()
})
