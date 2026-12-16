import { act, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, it } from 'vitest'
import { keys } from '@/api/queries'
import { toListItem, makeAgent, makeProject } from '@/test/api'
import { makeAgentOverview } from '@/test/overview'
import { createTestQueryClient } from '@/test/render'
import { initialOverviewState, type OverviewState } from './overview-state'
import { RunStatusSection } from './RunStatusSection'
import { sidebarOrder } from './sidebar-order'

describe('the overview follows the sidebar order', () => {
  const p1 = crypto.randomUUID()
  const p2 = crypto.randomUUID()
  const a = makeAgentOverview({ name: 'a', projectId: p1 })
  const b = makeAgentOverview({ name: 'b', projectId: p1 })
  const c = makeAgentOverview({ name: 'c', projectId: p2 })
  const plat = makeAgentOverview({ name: 'plat', scope: 'platform', projectId: null })
  const late = makeAgentOverview({ name: 'late', projectId: p1 })
  const named = (rows: { name: string }[]) => rows.map((row) => row.name)

  it('orders projects as listed, platform Agents last, and each list as known; what is not known yet keeps its snapshot place', () => {
    const snapshot = [plat, a, b, c, late]
    expect(named(sidebarOrder(snapshot, [p2, p1], new Map([[p1, [b.agentId, a.agentId]]])))).toEqual(['c', 'b', 'a', 'late', 'plat'])
    // Nothing known: the snapshot order, platform last.
    expect(named(sidebarOrder(snapshot, undefined, new Map()))).toEqual(['a', 'b', 'c', 'late', 'plat'])
  })

  it('reorders an open overview when the cached lists change', async () => {
    const client = createTestQueryClient()
    const project1 = makeProject({ id: p1, name: 'one' })
    const project2 = makeProject({ id: p2, name: 'two' })
    client.setQueryData(keys.projects, { projects: [project1, project2] })
    const live: OverviewState = { ...initialOverviewState, synced: true, connection: 'open', agents: [a, b, c] }
    const router = createMemoryRouter([{ path: '/', element: <RunStatusSection live={live} /> }])
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    const rowNames = () =>
      within(screen.getByRole('table'))
        .getAllByRole('row')
        .slice(1)
        .map((row) => ['a', 'b', 'c'].find((name) => within(row).queryByText(name, { exact: true })))
    expect(rowNames()).toEqual(['a', 'b', 'c'])

    const listed = (id: string, name: string, projectId: string) => toListItem(makeAgent({ id, name, projectId }))
    act(() => {
      client.setQueryData(keys.projects, { projects: [project2, project1] })
      client.setQueryData(keys.scopeAgents(p1), { agents: [listed(b.agentId, 'b', p1), listed(a.agentId, 'a', p1)] })
    })
    await waitFor(() => expect(rowNames()).toEqual(['c', 'b', 'a']))
  })
})
