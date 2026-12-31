import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { consoleKeys } from '@/api/console-inbox'
import { routes } from '@/app/routes'
import { apiUrl, defaultProject, makeAgent, makeProject } from '@/test/api'
import { agentParty, consoleParty, makeInboxMessage, pendingOf, summaryOf } from '@/test/inbox'
import { makeUsageRow, usagePage } from '@/test/overview'
import { projectBackend } from '@/test/projects'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { makeTaskDetail } from '@/test/tasks'

const projectUrl = (name: string) => `/p/${encodeURIComponent(name)}`

describe('Project home (/p/:projectName)', () => {
  it('renders project overview with header tabs (Overview · Tasks · Folder · Settings), KPI cards, local folder subtitle, running tasks, and Agents sorted by state', async () => {
    const proj = makeProject({ name: 'loop-now' })
    const idleAgent = makeAgent({ name: 'loop-now-web', projectId: proj.id })
    const busyAgent = makeAgent({ name: 'loop-now-main', projectId: proj.id, busy: true })
    const askAgent = makeAgent({ name: 'loop-now-server', projectId: proj.id })
    const question = makeInboxMessage({
      from: agentParty(askAgent),
      to: consoleParty,
      text: 'Confirm stats.go change?',
      whenBusy: null,
      question: {
        options: [{ id: '1', label: 'Approve' }],
        expiresAt: '2099-01-01T00:00:00Z',
        state: 'open',
        answer: null,
      },
    })
    const runningTask = {
      ...makeTaskDetail(proj.id, proj.name).task,
      id: '00000000-0000-7000-8000-000000000501',
      number: 51,
      title: 'Sidebar tree redesign',
      status: 'running' as const,
      reason: null,
      currentAgentId: busyAgent.id,
      currentStepId: 'verify',
      currentStepTitle: 'Verify',
      currentNodes: [{ nodeRunId: 'nr1', stepId: 'verify', stepTitle: 'Verify', agentId: busyAgent.id, branch: null }],
    }

    const backend = projectBackend({ projects: [defaultProject, proj], agents: [idleAgent, busyAgent, askAgent] })
    server.use(
      ...backend.handlers,
      http.get(apiUrl(`/projects/${proj.id}/local-directories`), () =>
        HttpResponse.json({
          revision: 1,
          directories: [{ path: '/Users/dev/projects/loop-now', status: 'ok' }],
        }),
      ),
      http.get(apiUrl(`/projects/${proj.id}/tasks/counts`), () =>
        HttpResponse.json({ preparing: 0, running: 2, waiting: 0, blocked: 0 }),
      ),
      http.get(apiUrl(`/projects/${proj.id}/tasks`), () =>
        HttpResponse.json({ tasks: [runningTask], nextCursor: null }),
      ),
      http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pendingOf([question], () => proj.id))),
      http.get(apiUrl('/usage'), () =>
        HttpResponse.json(usagePage([makeUsageRow({ projectId: proj.id, input: 10_000_000, output: 2_400_000 })])),
      ),
    )

    const user = userEvent.setup()
    const { router } = renderRoutes(routes, projectUrl(proj.name))

    // Heading and subtitle with Agent count and bound local directory.
    expect(await screen.findByRole('heading', { level: 1, name: 'loop-now' })).toBeInTheDocument()
    expect(await screen.findByText(/3 Agents · Local folder \/Users\/dev\/projects\/loop-now/)).toBeInTheDocument()

    // Header tabs match the Agent page's segmented tab switcher: Overview · Tasks · Folder · Settings.
    const tabs = screen.getByRole('navigation', { name: 'loop-now sections' })
    expect(within(tabs).getAllByRole('link').map((l) => l.textContent)).toEqual(['Overview', 'Tasks', 'Folder', 'Settings'])
    expect(within(tabs).getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page')

    // KPI summary cards: Needs you (1), Running tasks (2), Today's usage (12.4M).
    const kpis = screen.getByRole('region', { name: 'Project summary' })
    await waitFor(() => expect(within(kpis).getByText('Needs you').parentElement).toHaveTextContent('1'))
    await waitFor(() => expect(within(kpis).getByRole('link', { name: /Active tasks/ })).toHaveTextContent('2'))
    await waitFor(() => expect(within(kpis).getByRole('link', { name: /Today's usage/ })).toHaveTextContent('12.4M'))

    // Active task card lists the running task and links to its detail page.
    const tasksRegion = await screen.findByRole('region', { name: 'Active tasks' })
    expect(within(tasksRegion).getByRole('link', { name: /Sidebar tree redesign/ })).toHaveAttribute(
      'href',
      `${projectUrl(proj.name)}/tasks/${runningTask.id}`,
    )

    // Agents list orders needs-you first, then replying, then idle.
    const agentsList = await screen.findByRole('list', { name: 'Project Agents' })
    const agentLinks = within(agentsList).getAllByRole('link')
    expect(agentLinks.map((l) => l.textContent)).toEqual([
      expect.stringContaining('loop-now-server'),
      expect.stringContaining('loop-now-main'),
      expect.stringContaining('loop-now-web'),
    ])
    expect(agentLinks[0]).toHaveTextContent('Needs reply')
    expect(agentLinks[0]).toHaveTextContent('Confirm stats.go change?')
    expect(agentLinks[1]).toHaveTextContent('Replying')
    expect(agentLinks[1]).toHaveTextContent('Task #51 · Verify')
    expect(agentLinks[2]).toHaveTextContent('Idle')
    expect(agentLinks[2]).toHaveAttribute('href', `${projectUrl(proj.name)}/agents/${idleAgent.id}/chat`)

    // Clicking header tabs switches cleanly across Tasks, Folder, Settings, and back to Overview.
    await user.click(within(tabs).getByRole('link', { name: 'Tasks' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`${projectUrl(proj.name)}/tasks`))
    expect(within(screen.getByRole('navigation', { name: 'loop-now sections' })).getByRole('link', { name: 'Tasks' })).toHaveAttribute('aria-current', 'page')

    await user.click(within(screen.getByRole('navigation', { name: 'loop-now sections' })).getByRole('link', { name: 'Folder' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`${projectUrl(proj.name)}/folder`))
    expect(within(screen.getByRole('navigation', { name: 'loop-now sections' })).getByRole('link', { name: 'Folder' })).toHaveAttribute('aria-current', 'page')

    await user.click(within(screen.getByRole('navigation', { name: 'loop-now sections' })).getByRole('link', { name: 'Settings' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`${projectUrl(proj.name)}/settings`))
    expect(within(screen.getByRole('navigation', { name: 'loop-now sections' })).getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')

    await user.click(within(screen.getByRole('navigation', { name: 'loop-now sections' })).getByRole('link', { name: 'Overview' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(projectUrl(proj.name)))
  })

  it('clears the count and Agent badge when an approval expires, even if an older server still counts it as unread', async () => {
    const project = makeProject({ name: 'support' })
    const agent = makeAgent({ name: 'manager', projectId: project.id })
    const from = agentParty(agent)
    const approval = makeInboxMessage({
      from, to: consoleParty, text: 'Run make?',
      question: { kind: 'permission', permissionRequestId: crypto.randomUUID(), options: [], expiresAt: '2099-01-01T00:00:00Z', state: 'open', answer: null },
    })
    let pending = pendingOf([approval], () => project.id)
    server.use(
      ...projectBackend({ projects: [defaultProject, project], agents: [agent] }).handlers,
      http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pending)),
    )
    const { client } = renderRoutes(routes, projectUrl(project.name))
    const summary = await screen.findByRole('region', { name: 'Project summary' })
    const count = within(summary).getByText('Needs you').parentElement
    const list = await screen.findByRole('list', { name: 'Project Agents' })
    const row = within(list).getByRole('link', { name: /manager/ })
    await waitFor(() => expect(count).toHaveTextContent('1'))
    expect(row).toHaveTextContent('Needs reply')

    approval.question = { ...approval.question!, state: 'expired' }
    pending = {
      questions: [], unread: [{ message: summaryOf(approval), projectId: project.id }],
      byAgent: [{ agentId: agent.id, projectId: project.id, questions: 0, unread: 1 }], byTask: [],
    }
    await client.invalidateQueries({ queryKey: consoleKeys.pending })
    await waitFor(() => expect(count).toHaveTextContent('0'))
    expect(row).toHaveTextContent('Idle')
    expect(row).not.toHaveTextContent('Needs reply')

    const note = makeInboxMessage({ from, to: consoleParty, text: 'The build is ready' })
    pending = pendingOf([approval, note], () => project.id)
    await client.invalidateQueries({ queryKey: consoleKeys.pending })
    await waitFor(() => expect(count).toHaveTextContent('1'))
    expect(row).toHaveTextContent('Needs reply')
    expect(row).toHaveTextContent(note.text)
  })

  it('shows an empty Agent state with a New Agent button when the project has no Agents', async () => {
    const empty = makeProject({ name: 'sandbox' })
    server.use(...projectBackend({ projects: [defaultProject, empty], agents: [] }).handlers)
    const user = userEvent.setup()
    renderRoutes(routes, projectUrl(empty.name))

    expect(await screen.findByRole('heading', { level: 1, name: 'sandbox' })).toBeInTheDocument()
    const agentsRegion = await screen.findByRole('region', { name: 'Project Agents' })
    expect(within(agentsRegion).getByText('No Agents in this project yet.')).toBeVisible()
    await user.click(within(agentsRegion).getByRole('button', { name: 'New Agent' }))
    expect(await screen.findByRole('dialog', { name: 'New Agent' })).toBeInTheDocument()
  })
})
