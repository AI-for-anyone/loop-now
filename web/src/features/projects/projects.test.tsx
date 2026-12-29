import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import type { Schemas } from '@/api/client'
import { ProjectScopeRoute } from '@/features/projects/ScopeRoute'
import { apiUrl, defaultAgentsPath, defaultProject, makeAgent, makeProject } from '@/test/api'
import { projectBackend } from '@/test/projects'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { findProjectAgentsList, sidebar } from '@/test/shell'

const base = (name: string) => `/p/${encodeURIComponent(name)}`

function setup() {
  const other = makeProject({ name: 'model-access' })
  const a = makeAgent({ name: 'dev-helper', projectId: other.id })
  const b = makeAgent({ name: 'Patrol assistant', scope: 'platform', projectId: null })
  const c = makeAgent({ name: 'Default assistant' })
  const backend = projectBackend({ projects: [defaultProject, other], agents: [a, b, c] })
  server.use(...backend.handlers)
  return { ...backend, other, a, b, c }
}

describe('URLs with a project', () => {
  it('opening a project Agent\'s Chat page directly: the sidebar expands that project with the Agent selected and collapses unrelated projects', async () => {
    const { a } = setup()
    renderRoutes(routes, `${base('model-access')}/agents/${a.id}/chat`)
    const list = await findProjectAgentsList('model-access')
    await waitFor(() => expect(within(list).getByRole('link', { name: /dev-helper/ })).toHaveAttribute('aria-current', 'page'))
    expect(within(list).queryByRole('link', { name: /Default assistant/ })).toBeNull()
    expect(await screen.findByRole('log')).toBeInTheDocument()
    expect(within(sidebar()).queryByRole('button', { name: /Switch scope/i })).toBeNull()
  })

  it('a project\'s Agents page does not stop at the empty hint: it opens the Manager\'s chat, or the first Agent when there is no Manager; the platform still asks to pick from the sidebar', async () => {
    const { state, other, a } = setup()
    const second = makeAgent({ name: 'Planning assistant', projectId: other.id })
    state.agents.push(second)
    state.projects.find((p) => p.id === other.id)!.managerAgentId = second.id
    const first = renderRoutes(routes, `${base('model-access')}/agents`)
    await waitFor(() => expect(first.router.state.location.pathname).toBe(`${base('model-access')}/agents/${second.id}/chat`))
    expect(first.router.state.historyAction).toBe('REPLACE')
    first.unmount()

    state.projects.find((p) => p.id === other.id)!.managerAgentId = null
    const next = renderRoutes(routes, `${base('model-access')}/agents`)
    await waitFor(() => expect(next.router.state.location.pathname).toBe(`${base('model-access')}/agents/${a.id}/chat`))
    next.unmount()

    const platform = renderRoutes(routes, '/platform/agents')
    expect(await screen.findByText('Pick an Agent in the sidebar.')).toBeInTheDocument()
    expect(platform.router.state.location.pathname).toBe('/platform/agents')
  })

  it('unknown project name: explains it may have been renamed or deleted and offers a way to the default project', async () => {
    setup()
    renderRoutes(routes, `${base('Old name')}/agents`)
    expect(await screen.findByText('Can\'t find project "Old name"')).toBeInTheDocument()
    expect(screen.getByText('It may have been renamed or deleted. Use the sidebar to find other projects.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Go to the default project' })).toHaveAttribute('href', base(defaultProject.name))
  })

  it('names are case-sensitive, and project names with spaces and special characters survive the round trip', async () => {
    const weird = makeProject({ name: 'Data Lab ?%' })
    const agent = makeAgent({ name: 'Analysis assistant', projectId: weird.id })
    server.use(...projectBackend({ projects: [defaultProject, weird], agents: [agent] }).handlers)
    const { router } = renderRoutes(routes, `${base('Data Lab ?%')}/agents/${agent.id}`)
    await waitFor(() => expect(router.state.location.pathname).toBe(`${base('Data Lab ?%')}/agents/${agent.id}/chat`))
    expect(await screen.findByRole('heading', { level: 1, name: 'Analysis assistant' })).toBeInTheDocument()
  })

  it('project renamed while open: follows it by ID to the URL with the new name and says so, without adding a history entry', async () => {
    const { state, other, a } = setup()
    const { router, client } = renderRoutes(routes, `${base('model-access')}/agents/${a.id}/chat`)
    await findProjectAgentsList('model-access')
    state.projects.find((p) => p.id === other.id)!.name = 'Model adapters'
    await act(() => client.invalidateQueries({ queryKey: ['projects'] }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`${base('Model adapters')}/agents/${a.id}/chat`))
    expect(router.state.historyAction).toBe('REPLACE')
    const note = await screen.findByText('Project "model-access" was renamed to "Model adapters" elsewhere; the address has been updated.')
    // It stands below the line where the folded left side's button is.
    expect(note.closest('[role="status"]')!.previousElementSibling).toHaveAttribute('data-barless-top')
    expect(await screen.findByRole('log')).toBeInTheDocument()
    await userEvent.setup().click(within(note.parentElement!).getByRole('button', { name: 'Got it' }))
    await waitFor(() => expect(screen.queryByText(/was renamed to/)).toBeNull())
    expect(within(sidebar()).getByRole('link', { name: 'Model adapters' })).toBeInTheDocument()
  })

  it('the note about a rename stays away when it is dismissed before the address has changed', async () => {
    const { state, other } = setup()
    let arrive = () => {}
    const onTheWay = new Promise<null>((resolve) => {
      arrive = () => resolve(null)
    })
    const slow = [
      {
        path: '/p/:projectName',
        element: <ProjectScopeRoute />,
        loader: ({ params }: { params: { projectName?: string } }) => (params.projectName === 'model-access' ? null : onTheWay),
        children: [{ index: true, element: <p>The page</p> }],
      },
    ]
    const { router, client } = renderRoutes(slow, base('model-access'))
    await screen.findByText('The page')
    state.projects.find((p) => p.id === other.id)!.name = 'Model adapters'
    await act(() => client.invalidateQueries({ queryKey: ['projects'] }))
    await screen.findByText(/was renamed to/)
    expect(router.state.location.pathname).toBe(base('model-access'))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByText(/was renamed to/)).toBeNull()
    await act(async () => arrive())
    await waitFor(() => expect(router.state.location.pathname).toBe(base('Model adapters')))
    expect(screen.queryByText(/was renamed to/)).toBeNull()
  })

  it('project deleted while open: says the project was deleted and offers a way to the default project', async () => {
    const { state, other } = setup()
    const { client } = renderRoutes(routes, `${base('model-access')}/agents`)
    await findProjectAgentsList('model-access')
    state.projects = state.projects.filter((p) => p.id !== other.id)
    await act(() => client.invalidateQueries({ queryKey: ['projects'] }))
    expect(await screen.findByText('Project "model-access" was deleted')).toBeInTheDocument()
    expect(screen.getByText('It was deleted elsewhere; its Agents are hidden from the list.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Go to the default project' })).toBeInTheDocument()
  })

  it('opening an old URL: switches to the URL where the Agent actually lives and keeps the hash', async () => {
    const { a } = setup()
    const { router } = renderRoutes(routes, `/agents/${a.id}/chat#run-r1`)
    await waitFor(() => expect(router.state.location.pathname).toBe(`${base('model-access')}/agents/${a.id}/chat`))
    expect(router.state.location.hash).toBe('#run-r1')
  })

  it('the project in the URL does not match the Agent: switches to the URL where the platform Agent actually lives and selects it in Platform Agents', async () => {
    const { b } = setup()
    const { router } = renderRoutes(routes, `${defaultAgentsPath}/${b.id}/config`)
    await waitFor(() => expect(router.state.location.pathname).toBe(`/platform/agents/${b.id}/config`))
    await waitFor(() =>
      expect(within(screen.getByRole('list', { name: 'Platform Agents' })).getByRole('link', { name: /Patrol assistant/ })).toHaveAttribute('aria-current', 'page'),
    )
  })

  it('old URL /agents opens the default project\'s Agents page', async () => {
    setup()
    const view = renderRoutes(routes, '/agents')
    await waitFor(() => expect(view.router.state.location.pathname).toBe(defaultAgentsPath))
  })
})

describe('New project', () => {
  it('checks the naming rules first; on a duplicate name, explains next to the name and keeps the input; on success, opens the new project\'s Home page', async () => {
    const { state } = setup()
    const user = userEvent.setup()
    const { router } = renderRoutes(routes, defaultAgentsPath)
    await user.click(within(sidebar()).getByRole('button', { name: /^New…/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'New project' }))
    const dialog = await screen.findByRole('dialog', { name: 'New project' })
    const input = within(dialog).getByLabelText('Project name')

    await user.type(input, 'a/b')
    await user.click(within(dialog).getByRole('button', { name: 'Create' }))
    expect(within(dialog).getByText('Names can\'t contain "/" or "#"')).toBeInTheDocument()
    expect(state.requests.filter((r) => r.method === 'POST')).toHaveLength(0)

    await user.clear(input)
    await user.type(input, 'model-access')
    await user.click(within(dialog).getByRole('button', { name: 'Create' }))
    expect(await within(dialog).findByText('A project with this name already exists. Pick another.')).toBeInTheDocument()
    expect(input).toHaveValue('model-access')

    await user.clear(input)
    await user.type(input, 'Docs site')
    await user.click(within(dialog).getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(base('Docs site')))
    expect(await screen.findByText('No Agents in this project yet.')).toBeInTheDocument()
    expect(within(sidebar()).getByRole('link', { name: 'Docs site' })).toHaveAttribute('aria-current', 'page')
  })
})

describe('The Skills library is global', () => {
  const templates: Schemas['SkillTemplateSummary'][] = ['pdf-tools', 'git-review'].map((name) => ({
    id: `sk-${name}`,
    name,
    description: `Description of ${name}`,
    fileCount: 1,
    createdAt: '2026-10-12T08:00:00Z',
    updatedAt: '2026-10-12T08:00:00Z',
  }))

  it('the Skills library page and “Add from library” for Agents in different scopes list the same templates', async () => {
    const { a, b } = setup()
    server.use(http.get(apiUrl('/skills'), () => HttpResponse.json({ skills: templates })))
    const user = userEvent.setup()
    const { unmount } = renderRoutes(routes, '/skills')
    const names = async () => (await screen.findAllByRole('link', { name: /pdf-tools|git-review/ })).map((l) => l.textContent)
    const first = await names()
    expect(first).toHaveLength(2)
    unmount()

    for (const path of [`${base('model-access')}/agents/${a.id}/config`, `/platform/agents/${b.id}/config`]) {
      const view = renderRoutes(routes, path)
      await user.click(within(await screen.findByRole('region', { name: 'Skills' })).getByRole('button', { name: 'Add from library' }))
      const dialog = await screen.findByRole('dialog')
      expect(await within(dialog).findByText('pdf-tools')).toBeInTheDocument()
      expect(within(dialog).getByText('git-review')).toBeInTheDocument()
      view.unmount()
    }
  })
})
