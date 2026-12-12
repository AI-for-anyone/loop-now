import { act, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import type { Schemas } from '@/api/client'
import { tasksPath } from '@/api/tasks'
import { apiUrl, defaultProject, projectsUrl } from '@/test/api'
import { makeCall, makeCallStats } from '@/test/call-stats'
import { FakeEventSource } from '@/test/fake-event-source'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import { taskRunTimeline } from '@/test/task-inbox'
import { makeTaskDetail, makeTaskMessage, nodeId, runId, taskId } from '@/test/tasks'

describe('model call figures of a task node', () => {
  it('the node’s message box shows its turn’s latest call and follows the task stream', async () => {
    const detail = makeTaskDetail(defaultProject.id)
    const node = detail.nodes[1]
    const reply: Schemas['TaskMessage'] = { ...makeTaskMessage(nodeId, 'Working.'), status: 'running', runId }
    let calls = [makeCall({ seq: 1, contextWindow: 200_000 })]
    let compaction: Schemas['ContextCompactionStat'] | null = null
    server.use(
      ...baseHandlers([]),
      http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })),
      http.get(apiUrl(`/tasks/${taskId}`), () => HttpResponse.json(detail)),
      http.get(apiUrl(`/tasks/${taskId}/nodes/:node/message-capability`), ({ params }) => HttpResponse.json({ taskId, nodeRunId: params.node, agentId: node.agentId, runtimeId: node.runtimeId, canSend: true, reason: null, handlingHint: null })),
      http.get(apiUrl(`/tasks/${taskId}/nodes/:node/messages`), ({ params }) => HttpResponse.json({ messages: params.node === nodeId ? [reply] : [], nextCursor: null })),
      http.get(apiUrl(`/tasks/${taskId}/nodes/:node/queue`), ({ params }) => HttpResponse.json({ taskId, nodeRunId: params.node, items: [] })),
      http.get(apiUrl(`/tasks/${taskId}/nodes/:node/runs/:run/timeline`), () => HttpResponse.json(taskRunTimeline())),
      http.get(apiUrl(`/tasks/${taskId}/nodes/:node/call-stats`), ({ params }) =>
        HttpResponse.json(params.node === nodeId ? makeCallStats(runId, calls, {}, { compaction }) : { runId: null, calls: [], totals: { replies: 0, calls: 0, durationMs: null, context: null, cacheRead: null } })),
    )
    renderRoutes(routes, `${tasksPath(defaultProject.name)}/${taskId}`)
    // The ring sits in the box's row, just left of its buttons (Stop while the turn runs); no line under the box.
    const meter = await screen.findByRole('button', { name: 'Context 9% (17k / 200k)' })
    // The same slim ring as an Agent's chat, nothing inside, in the row's 32 px button.
    expect(meter.textContent).toBe('')
    expect(meter).toHaveStyle({ width: '32px', height: '32px' })
    expect(meter.querySelector('[data-context-ring]')).toHaveStyle({ width: '16px', height: '16px' })
    expect(meter.nextElementSibling).toBe(screen.getByRole('button', { name: 'Stop the current reply' }))
    expect(document.querySelectorAll('[data-context-meter]')).toHaveLength(1)
    expect(document.querySelector('[data-call-stats-line]')).toBeNull()

    calls = [calls[0], makeCall({ seq: 2, context: 190_000, contextWindow: 200_000 })]
    const events = FakeEventSource.instances.find((source) => source.url.endsWith(`/tasks/${taskId}/events`))!
    act(() => events.emit('task.node.call.updated', { taskId, nodeRunId: nodeId, runId, call: calls[1] }, '30'))
    await screen.findByRole('button', { name: 'Context 95% (190k / 200k) · The context is nearly full' })
    expect(document.querySelector('[data-context-meter] [data-context-ring]')).toHaveAttribute('data-context-ring', 'warning')

    // The CLI compacts the context by itself in the turn: the ring shows the context after it at once.
    compaction = { at: '2026-12-08T10:00:20.000Z', reason: 'auto', tokensBefore: 190_000, tokensAfter: 21_000 }
    act(() => events.emit('task.node.context.compacted', { taskId, nodeRunId: nodeId, runId, compaction }, '31'))
    await screen.findByRole('button', { name: 'Context 11% (21k / 200k, estimated after compaction)' })
    expect(document.querySelector('[data-context-meter] [data-context-ring]')).toHaveAttribute('data-context-ring', 'calm')
  })
})
