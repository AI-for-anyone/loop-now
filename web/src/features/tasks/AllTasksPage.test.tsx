import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { tasksPath } from '@/api/tasks'
import { routes } from '@/app/routes'
import { apiUrl, defaultProject, makeAgent, makeProject, projectsUrl, toListItem } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import { makeTaskDetail } from '@/test/tasks'

function setupMultiProject() {
  const alpha = makeProject({ name: 'alpha' })
  const beta = makeProject({ name: 'beta' })
  const alphaAgent = makeAgent({ name: 'alpha-dev', projectId: alpha.id })
  const betaAgent = makeAgent({ name: 'beta-qa', projectId: beta.id })

  const t1 = {
    ...makeTaskDetail(alpha.id, alpha.name).task,
    id: '00000000-0000-7000-8000-000000000401',
    number: 1,
    title: 'Ship alpha API',
    status: 'running' as const,
    reason: null,
    currentAgentId: alphaAgent.id,
    currentNodes: [{ nodeRunId: 'n1', stepId: 'build', stepTitle: 'Build', agentId: alphaAgent.id, branch: null }],
    updatedAt: '2026-11-29T10:00:00Z',
  }
  const t2 = {
    ...makeTaskDetail(beta.id, beta.name).task,
    id: '00000000-0000-7000-8000-000000000402',
    number: 7,
    title: 'Verify beta release',
    status: 'blocked' as const,
    reason: 'Waiting for QA sign-off',
    currentAgentId: betaAgent.id,
    currentNodes: [{ nodeRunId: 'n2', stepId: 'qa', stepTitle: 'QA', agentId: betaAgent.id, branch: null }],
    updatedAt: '2026-11-30T12:00:00Z',
  }
  const t3 = {
    ...makeTaskDetail(alpha.id, alpha.name).task,
    id: '00000000-0000-7000-8000-000000000403',
    number: 2,
    title: 'Archive alpha logs',
    status: 'completed' as const,
    reason: null,
    currentAgentId: null,
    currentStepId: null,
    currentStepTitle: null,
    currentNodes: [],
    updatedAt: '2026-11-28T08:00:00Z',
  }

  server.use(
    ...baseHandlers([]),
    http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject, alpha, beta] })),
    http.get(apiUrl(`/projects/${defaultProject.id}/agents`), () => HttpResponse.json({ agents: [] })),
    http.get(apiUrl(`/projects/${alpha.id}/agents`), () => HttpResponse.json({ agents: [toListItem(alphaAgent)] })),
    http.get(apiUrl(`/projects/${beta.id}/agents`), () => HttpResponse.json({ agents: [toListItem(betaAgent)] })),
    http.get(apiUrl(`/projects/${defaultProject.id}/tasks`), () => HttpResponse.json({ tasks: [], nextCursor: null })),
    http.get(apiUrl(`/projects/${alpha.id}/tasks`), ({ request }) => {
      const cursor = new URL(request.url).searchParams.get('cursor')
      if (cursor === 'alpha-p2') {
        return HttpResponse.json({ tasks: [t3], nextCursor: null })
      }
      return HttpResponse.json({ tasks: [t1], nextCursor: 'alpha-p2' })
    }),
    http.get(apiUrl(`/projects/${beta.id}/tasks`), () => HttpResponse.json({ tasks: [t2], nextCursor: null })),
    http.get(apiUrl(`/projects/${defaultProject.id}/tasks/counts`), () =>
      HttpResponse.json({ preparing: 0, running: 0, waiting: 0, blocked: 0 }),
    ),
    http.get(apiUrl(`/projects/${alpha.id}/tasks/counts`), () =>
      HttpResponse.json({ preparing: 0, running: 1, waiting: 0, blocked: 0 }),
    ),
    http.get(apiUrl(`/projects/${beta.id}/tasks/counts`), () =>
      HttpResponse.json({ preparing: 0, running: 0, waiting: 0, blocked: 1 }),
    ),
  )

  return { alpha, beta, alphaAgent, betaAgent, t1, t2, t3 }
}

describe('All-projects Tasks page (/tasks)', () => {
  it('merges tasks across all projects newest first, shows each task project and responsible Agent, and aggregates unfinished counts', async () => {
    const { alpha, beta, t1, t2 } = setupMultiProject()
    renderRoutes(routes, '/tasks')

    expect(await screen.findByRole('heading', { level: 1, name: 'Tasks' })).toBeInTheDocument()
    const list = await screen.findByRole('list', { name: 'Tasks' })
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2))

    const rows = within(list).getAllByRole('listitem')
    // Sorted by updatedAt descending: beta task (Nov 30) before alpha task (Nov 29).
    expect(within(rows[0]).getByRole('link', { name: 'Verify beta release' })).toHaveAttribute('href', `${tasksPath(beta.name)}/${t2.id}`)
    expect(within(rows[0]).getByRole('link', { name: beta.name })).toHaveAttribute('href', `/p/${encodeURIComponent(beta.name)}`)
    expect(await within(rows[0]).findByText('beta-qa')).toBeInTheDocument()

    expect(within(rows[1]).getByRole('link', { name: 'Ship alpha API' })).toHaveAttribute('href', `${tasksPath(alpha.name)}/${t1.id}`)
    expect(within(rows[1]).getByRole('link', { name: alpha.name })).toHaveAttribute('href', `/p/${encodeURIComponent(alpha.name)}`)
    expect(await within(rows[1]).findByText('alpha-dev')).toBeInTheDocument()

    // Aggregated counts across projects: 1 active (alpha), 1 blocked (beta).
    const filters = screen.getByRole('group', { name: 'Status filter' })
    await waitFor(() => {
      expect(within(filters).getByRole('button', { name: /In progress/ })).toHaveTextContent('1')
      expect(within(filters).getByRole('button', { name: /Blocked/ })).toHaveTextContent('1')
    })
  })

  it('filters by project and by status, and loads additional pages across projects', async () => {
    const { alpha } = setupMultiProject()
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, '/tasks')

    const list = await screen.findByRole('list', { name: 'Tasks' })
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2))

    // Load more fetches the next page from projects that still have nextCursor.
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await within(list).findByRole('link', { name: 'Archive alpha logs' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()

    // Status filter narrows to Blocked.
    await user.click(within(screen.getByRole('group', { name: 'Status filter' })).getByRole('button', { name: /Blocked/ }))
    expect(within(list).getAllByRole('listitem')).toHaveLength(1)
    expect(within(list).getByRole('link', { name: 'Verify beta release' })).toBeInTheDocument()

    // Reset status filter to All, then filter by project "alpha".
    await user.click(within(screen.getByRole('group', { name: 'Status filter' })).getByRole('button', { name: /^All/ }))
    const projectSelect = screen.getByRole('combobox', { name: 'Project' })
    await user.selectOptions(projectSelect, alpha.name)
    await waitFor(() => expect(router.state.location.search).toBe(`?project=${encodeURIComponent(alpha.name)}`))
    await waitFor(() => {
      const visible = within(screen.getByRole('list', { name: 'Tasks' })).getAllByRole('listitem')
      expect(visible).toHaveLength(2)
      expect(visible.every((row) => row.textContent?.includes('alpha'))).toBe(true)
    })
  })

  it('shows an empty state when no project has any tasks', async () => {
    server.use(
      ...baseHandlers([]),
      http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })),
      http.get(apiUrl(`/projects/${defaultProject.id}/tasks`), () => HttpResponse.json({ tasks: [], nextCursor: null })),
    )
    renderRoutes(routes, '/tasks')
    expect(await screen.findByText('No tasks across any project yet.')).toBeVisible()
  })
})
