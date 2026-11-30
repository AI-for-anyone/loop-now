import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { routes } from '@/app/routes'
import { apiUrl, defaultProject, makeProject, projectsUrl } from '@/test/api'
import { FakeEventSource } from '@/test/fake-event-source'
import { anomalyPage, makeAgentOverview, makeAnomaly, makeUsageRow, nextId, renderOverview, usagePage } from '@/test/overview'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { sidebar } from '@/test/shell'

const other = makeProject({ name: 'model-access' })
const empty = makeProject({ name: 'Sandbox' })
const base = (name: string) => `/p/${encodeURIComponent(name)}`
const navLink = (name: string) => within(sidebar()).getByRole('link', { name })
const scopeToggle = () => screen.getByRole('radiogroup', { name: 'Scope' })
const overviewTab = (name: string | RegExp) => screen.getByRole('tab', { name })

const stream = () => FakeEventSource.instances.filter((s) => s.url.includes('/overview/events')).at(-1)!
async function snapshot(agents: Schemas['AgentOverview'][]) {
  await act(async () => stream().open())
  await act(async () => {
    stream().emit('snapshot', { agents }, nextId())
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
}

function recordingHandlers(usage: Schemas['UsagePage'] = usagePage([]), anomalies: Schemas['AnomalyPage'] = anomalyPage([])) {
  const queries = { usage: [] as URLSearchParams[], anomalies: [] as URLSearchParams[] }
  return {
    queries,
    handlers: [
      http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject, other, empty] })),
      http.get(apiUrl('/projects/:projectId/agents'), () => HttpResponse.json({ agents: [] })),
      http.get(apiUrl('/usage'), ({ request }) => {
        queries.usage.push(new URL(request.url).searchParams)
        return HttpResponse.json(usage)
      }),
      http.get(apiUrl('/anomalies'), ({ request }) => {
        queries.anomalies.push(new URL(request.url).searchParams)
        return HttpResponse.json(anomalies)
      }),
    ],
  }
}

describe('Overview filtering and project redirects', () => {
  it('legacy /?project=<name> redirects to the project Home page (/p/<name>)', async () => {
    const { handlers } = recordingHandlers()
    server.use(...handlers)
    const { router } = renderRoutes(routes, `/?project=${encodeURIComponent('model-access')}`)
    await waitFor(() => expect(router.state.location.pathname).toBe(base('model-access')))
    expect(await screen.findByRole('navigation', { name: 'model-access sections' })).toBeInTheDocument()
    expect(within(sidebar()).getByRole('link', { name: 'model-access' })).toHaveAttribute('aria-current', 'page')
  })

  it('legacy /?project=<unknown> redirects to /p/<unknown> and explains the project cannot be found', async () => {
    const { handlers } = recordingHandlers()
    server.use(...handlers)
    const { router } = renderRoutes(routes, `/?project=${encodeURIComponent('Old name')}`)
    await waitFor(() => expect(router.state.location.pathname).toBe(base('Old name')))
    expect(await screen.findByText('Can\'t find project "Old name"')).toBeInTheDocument()
  })

  it('choosing Platform on Overview: requests carry platform=true and the URL is ?platform=1 while keeping Overview and Tasks in the sidebar', async () => {
    const { queries, handlers } = recordingHandlers()
    const { user, router } = await renderOverview({ handlers })
    await snapshot([makeAgentOverview()])
    expect(within(scopeToggle()).getByRole('radio', { name: 'All' })).toHaveAttribute('aria-checked', 'true')
    await user.click(within(scopeToggle()).getByRole('radio', { name: 'Platform' }))
    await waitFor(() => expect(router.state.location.search).toBe('?platform=1'))
    expect(within(scopeToggle()).getByRole('radio', { name: 'Platform' })).toHaveAttribute('aria-checked', 'true')
    expect(navLink('Overview')).toHaveAttribute('href', '/')
    expect(navLink('Tasks')).toHaveAttribute('href', '/tasks')
    await waitFor(() => expect(stream().url).toContain('platform=true'))
    await waitFor(() => expect(queries.usage.at(-1)?.get('platform')).toBe('true'))
    await waitFor(() => expect(queries.anomalies.at(-1)?.get('platform')).toBe('true'))
  })

  it('with “All” chosen, rows in run status, usage and issues are labeled with their project, the platform or a deleted project', async () => {
    const a = makeAgentOverview({ name: 'Planning assistant', projectId: other.id })
    const b = makeAgentOverview({ name: 'Integration patrol', scope: 'platform', projectId: null })
    const { handlers } = recordingHandlers(
      usagePage([
        makeUsageRow({ agentId: a.agentId, agentName: 'Planning assistant', projectId: other.id }),
        makeUsageRow({ agentName: 'Legacy integration assistant', agentDeleted: true, projectId: '00000000-0000-7000-8000-dddddddddddd' }),
      ]),
      anomalyPage([makeAnomaly({ agentName: 'Integration patrol', scope: 'platform', projectId: null })]),
    )
    const { user } = await renderOverview({ handlers })
    await snapshot([a, b])
    const table = await screen.findByRole('table', { name: /Agent/ })
    const rowOf = (name: string) => within(table).getByText(name).closest('tr')!
    await waitFor(() => expect(rowOf('Planning assistant')).toHaveTextContent('model-access'))
    expect(rowOf('Integration patrol')).toHaveTextContent('Platform')

    await user.click(overviewTab(/^Usage/))
    const usage = await screen.findByRole('region', { name: 'Usage' })
    expect(await within(usage).findByText('Deleted project')).toBeInTheDocument()
    expect(within(usage).getByText('Planning assistant').closest('li')).toHaveTextContent('model-access')

    await user.click(overviewTab(/^Issues 24h/))
    const anomalies = await screen.findByRole('region', { name: 'Issues and failures' })
    expect(within(anomalies).getByText('Integration patrol').parentElement).toHaveTextContent('Platform')
  })

  it('the platform overview keeps Platform selected and lists projects in the sidebar tree', async () => {
    const { handlers } = recordingHandlers()
    await renderOverview({ path: '/?platform=1', handlers })
    expect(within(scopeToggle()).getByRole('radio', { name: 'Platform' })).toHaveAttribute('aria-checked', 'true')
    const projectsList = await within(sidebar()).findByRole('list', { name: 'Projects' })
    expect(await within(projectsList).findByRole('link', { name: 'model-access' })).toHaveAttribute('href', base(other.name))
    expect(navLink('Tasks')).toHaveAttribute('href', '/tasks')
  })

  it('the logo returns to the global overview from any project page', async () => {
    const { handlers } = recordingHandlers()
    server.use(...handlers)
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, base(other.name))
    await screen.findByRole('navigation', { name: 'model-access sections' })
    await user.click(screen.getByRole('link', { name: 'LOOP NOW' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(router.state.location.search).toBe('')
    expect(within(scopeToggle()).getByRole('radio', { name: 'All' })).toHaveAttribute('aria-checked', 'true')
  })
})
