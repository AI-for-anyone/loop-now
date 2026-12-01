import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { tasksPath } from '@/api/tasks'
import { routes } from '@/app/routes'
import { apiUrl, defaultProject, makeAgent, makeProject, projectsUrl, toListItem } from '@/test/api'
import { FakeEventSource } from '@/test/fake-event-source'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import { makeTaskDetail, taskListHandler } from '@/test/tasks'

function setupMultiProject() {
  const alpha = makeProject({ name: 'alpha' })
  const beta = makeProject({ name: 'beta' })
  const alphaAgent = makeAgent({ name: 'alpha-dev', projectId: alpha.id })
  const betaAgent = makeAgent({ name: 'beta-qa', projectId: beta.id })

  const t1: Schemas['TaskSummary'] = {
    ...makeTaskDetail(alpha.id, alpha.name).task,
    id: '00000000-0000-7000-8000-000000000401',
    number: 1,
    title: 'Ship alpha API',
    status: 'running',
    reason: null,
    currentAgentId: alphaAgent.id,
    currentNodes: [{ nodeRunId: 'n1', stepId: 'build', stepTitle: 'Build', agentId: alphaAgent.id, branch: null }],
    updatedAt: '2026-11-29T10:00:00Z',
  }
  const t2: Schemas['TaskSummary'] = {
    ...makeTaskDetail(beta.id, beta.name).task,
    id: '00000000-0000-7000-8000-000000000402',
    number: 7,
    title: 'Verify beta release',
    status: 'blocked',
    reason: 'Waiting for QA sign-off',
    currentAgentId: betaAgent.id,
    currentNodes: [{ nodeRunId: 'n2', stepId: 'qa', stepTitle: 'QA', agentId: betaAgent.id, branch: null }],
    updatedAt: '2026-11-30T12:00:00Z',
  }
  const t3: Schemas['TaskSummary'] = {
    ...makeTaskDetail(alpha.id, alpha.name).task,
    id: '00000000-0000-7000-8000-000000000403',
    number: 2,
    title: 'Archive alpha logs',
    status: 'completed',
    reason: null,
    currentAgentId: alphaAgent.id,
    currentStepId: null,
    currentStepTitle: null,
    currentNodes: [{ nodeRunId: 'n3', stepId: 'build', stepTitle: 'Build', agentId: alphaAgent.id, branch: null }],
    updatedAt: '2026-11-28T08:00:00Z',
  }
  let tasks = [t1, t2, t3]
  const seen: URLSearchParams[] = []

  server.use(
    ...baseHandlers([]),
    http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject, alpha, beta] })),
    http.get(apiUrl(`/projects/${defaultProject.id}/agents`), () => HttpResponse.json({ agents: [] })),
    http.get(apiUrl(`/projects/${alpha.id}/agents`), () => HttpResponse.json({ agents: [toListItem(alphaAgent)] })),
    http.get(apiUrl(`/projects/${beta.id}/agents`), () => HttpResponse.json({ agents: [toListItem(betaAgent)] })),
    taskListHandler(() => tasks, seen),
  )

  return {
    alpha, beta, alphaAgent, betaAgent, t1, t2, t3, seen,
    setTasks: (next: Schemas['TaskSummary'][]) => { tasks = next },
  }
}

const rowsOf = async () => within(await screen.findByRole('list', { name: 'Tasks' })).getAllByRole('listitem')
const titles = async () => (await rowsOf()).map((row) => within(row).getAllByRole('link')[0].textContent)

describe('All-projects Tasks page (/tasks)', () => {
  it('lists tasks across all projects newest first, with each task project and responsible Agent, and exact counts', async () => {
    const { alpha, beta, t1, t2 } = setupMultiProject()
    renderRoutes(routes, '/tasks')

    expect(await screen.findByRole('heading', { level: 1, name: 'Tasks' })).toBeInTheDocument()
    await waitFor(async () => expect(await rowsOf()).toHaveLength(3))
    const rows = await rowsOf()
    expect(within(rows[0]).getByRole('link', { name: 'Verify beta release' })).toHaveAttribute('href', `${tasksPath(beta.name)}/${t2.id}`)
    expect(within(rows[0]).getByRole('link', { name: beta.name })).toHaveAttribute('href', `/p/${encodeURIComponent(beta.name)}`)
    expect(await within(rows[0]).findByText('beta-qa')).toBeInTheDocument()
    expect(within(rows[1]).getByRole('link', { name: 'Ship alpha API' })).toHaveAttribute('href', `${tasksPath(alpha.name)}/${t1.id}`)
    expect(await within(rows[1]).findByText('alpha-dev')).toBeInTheDocument()

    const filters = screen.getByRole('group', { name: 'Status filter' })
    expect(within(filters).getAllByRole('button').map((button) => button.textContent)).toEqual(['All3', 'In progress1', 'Blocked1', 'Completed1', 'Cancelled0'])
    const header = screen.getByRole('heading', { level: 1, name: 'Tasks' }).closest('header')!
    expect(within(header).getByText('in progress').previousElementSibling).toHaveTextContent(/^1$/)
    // The table switches to its grid by its container's width.
    expect((await rowsOf())[0].closest('.\\@container')).not.toBeNull()
  })

  it('the project menu keeps its choice in the URL, limits the list to that project and its Agents', async () => {
    const { alpha, seen } = setupMultiProject()
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, '/tasks')
    await waitFor(async () => expect(await rowsOf()).toHaveLength(3))

    await user.selectOptions(screen.getByRole('combobox', { name: 'Project' }), alpha.name)
    await waitFor(() => expect(router.state.location.search).toBe(`?project=${alpha.name}`))
    await waitFor(async () => expect(await titles()).toEqual(['Ship alpha API', 'Archive alpha logs']))
    expect(seen.at(-1)?.get('projectId')).toBe(alpha.id)

    await user.click(screen.getByRole('button', { name: /^Responsible Agent/ }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['All Agents', 'alpha-dev'])
  })

  it('across projects the Agent menu lists every project’s Agents with their project, and picking one filters by it', async () => {
    const { alphaAgent, seen } = setupMultiProject()
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, '/tasks')
    await waitFor(async () => expect(await rowsOf()).toHaveLength(3))

    await user.click(screen.getByRole('button', { name: 'Responsible Agent: All Agents' }))
    const menu = await screen.findByRole('menu')
    await waitFor(() => expect(within(menu).getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['All Agents', 'alpha-devalpha', 'beta-qabeta']))
    await user.click(within(menu).getByRole('menuitemradio', { name: /alpha-dev/ }))
    await waitFor(() => expect(router.state.location.search).toBe(`?agent=${alphaAgent.id}`))
    await waitFor(async () => expect(await titles()).toEqual(['Ship alpha API', 'Archive alpha logs']))
    expect(seen.at(-1)?.get('agentId')).toBe(alphaAgent.id)
    expect(screen.getByRole('button', { name: 'Responsible Agent: alpha-dev' })).toBeInTheDocument()
  })

  it('a task change in any project re-reads the list', async () => {
    const { beta, t1, t2, t3, setTasks } = setupMultiProject()
    renderRoutes(routes, '/tasks')
    await waitFor(async () => expect(await rowsOf()).toHaveLength(3))
    const stream = FakeEventSource.instances.find((source) => source.url.endsWith(`/projects/${beta.id}/tasks/events`))!
    act(() => stream.open())
    const done = { ...t2, status: 'completed' as const, reason: null, updatedAt: '2026-12-01T00:00:00Z' }
    setTasks([t1, done, t3])
    act(() => stream.emit('task.updated', { task: done }, '5'))
    const filters = screen.getByRole('group', { name: 'Status filter' })
    await waitFor(() => expect(within(filters).getByRole('button', { name: /Completed/ })).toHaveTextContent('Completed2'))
  })

  it('shows an empty state when no project has any tasks', async () => {
    server.use(
      ...baseHandlers([]),
      http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })),
      taskListHandler([]),
    )
    renderRoutes(routes, '/tasks')
    expect(await screen.findByText('No tasks across any project yet.')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument()
  })
})
