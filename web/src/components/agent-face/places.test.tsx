import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { routes } from '@/app/routes'
import { AgentChatReply } from '@/features/chat/ChatBubble'
import { initialOverviewState } from '@/features/overview/overview-state'
import { RunStatusSection } from '@/features/overview/RunStatusSection'
import { TaskRow } from '@/features/tasks/TasksPage'
import { agentsUrl, defaultProject, makeActivity, makeAgent, makePermissionRequest, makeStatus, makeTaskStep, projectsUrl, toListItem } from '@/test/api'
import { makeAgentOverview } from '@/test/overview'
import { renderRoutes, renderWithQuery } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import { makeSleep } from '@/test/sleep'
import { makeTaskDetail } from '@/test/tasks'

// The mood an Agent's face shows in each place that knows how the Agent is doing.
const moods = (element: Element) => Array.from(element.querySelectorAll('[data-agent-face]'), (face) => face.getAttribute('data-mood'))

describe('faces in the task list', () => {
  const summary = makeTaskDetail(defaultProject.id, defaultProject.name).task
  const row = (overrides: Partial<Schemas['TaskSummary']>, pending?: { questions: number; unread: number }) => {
    const nodes = ['a', 'b'].map((agentId) => ({ nodeRunId: agentId, stepId: agentId, stepTitle: agentId, agentId, branch: null }))
    const { container } = renderWithQuery(
      <MemoryRouter><ul><TaskRow task={{ ...summary, currentNodes: nodes, ...overrides }} projectName="p" agentName={(id) => id} pending={pending} /></ul></MemoryRouter>,
    )
    return moods(container)
  }

  it('work while the task runs, and rest when it is blocked', () => {
    expect(row({ status: 'running' })).toEqual(['busy', 'busy'])
    expect(row({ status: 'blocked' })).toEqual(['idle', 'idle'])
  })

  it('of the only step under way wait when the task has a question for the person', () => {
    const [node] = summary.currentNodes
    expect(row({ status: 'waiting', currentNodes: [node] }, { questions: 1, unread: 0 })).toEqual(['wait'])
    expect(row({ status: 'waiting', currentNodes: [node] })).toEqual(['idle'])
    // With several steps under way the list does not know which one asks.
    expect(row({ status: 'running' }, { questions: 1, unread: 0 })).toEqual(['busy', 'busy'])
  })
})

describe('faces on the overview', () => {
  it('show a pending approval before work, and sleep', () => {
    const agent = (name: string, status: Partial<Schemas['AgentStatus']>) => {
      const overview = makeAgentOverview({ name })
      return { ...overview, status: makeStatus(overview.agentId, status) }
    }
    const agents = [
      agent('asks', { busy: true, permissionRequests: [makePermissionRequest()] }),
      agent('works', { busy: true }),
      agent('sleeps', { sleep: makeSleep({ state: 'sleeping' }) }),
      agent('rests', {}),
    ]
    renderWithQuery(<MemoryRouter><RunStatusSection live={{ ...initialOverviewState, synced: true, connection: 'open', agents }} /></MemoryRouter>)
    expect(moods(screen.getByRole('table'))).toEqual(['wait', 'busy', 'sleep', 'idle'])
  })
})

describe('the face above a reply', () => {
  const reply = (mood?: 'busy') => renderWithQuery(<AgentChatReply agent={{ id: 'a', name: 'ann' }} metadata={null} mood={mood}>text</AgentChatReply>).container
  it('rests, unless the reply is still being written', () => {
    expect(moods(reply())).toEqual(['idle'])
    expect(moods(reply('busy'))).toEqual(['busy'])
  })
})

describe('faces in a project', () => {
  const agent = makeAgent({ name: 'ann-dev' })
  const project = { ...defaultProject, managerAgentId: agent.id }
  const setup = (path: string, activity: Partial<Schemas['AgentActivity']>, taskSteps: Schemas['AgentTaskStep'][] = []) => {
    server.use(
      http.get(agentsUrl, () => HttpResponse.json({ agents: [{ ...toListItem({ ...agent, isManager: true }), activity: makeActivity(activity), taskSteps }] })),
      http.get(projectsUrl, () => HttpResponse.json({ projects: [project] })),
      ...baseHandlers([agent]),
    )
    return renderRoutes(routes, path)
  }

  it('the Agents of its start page show what they do', async () => {
    setup(`/p/${project.name}`, { state: 'waiting' })
    const list = await within(await screen.findByRole('main')).findByRole('list', { name: 'Project Agents' })
    await waitFor(() => expect(moods(list)).toEqual(['wait']))
  })

  it('the Manager in its settings too', async () => {
    setup(`/p/${project.name}/settings`, { state: 'done', unseen: true })
    const card = await screen.findByRole('region', { name: /Manager/ })
    await waitFor(() => expect(moods(card)).toEqual(['happy']))
  })

  it('rest while the Agent works or waits only in a task: on the start page, in the settings and in search', async () => {
    const taskSteps = [makeTaskStep({ waiting: true })]
    const start = setup(`/p/${project.name}`, {}, taskSteps)
    const list = await within(await screen.findByRole('main')).findByRole('list', { name: 'Project Agents' })
    await waitFor(() => expect(moods(list)).toEqual(['idle']))
    start.unmount()

    setup(`/p/${project.name}/settings`, {}, taskSteps)
    const card = await screen.findByRole('region', { name: /Manager/ })
    await waitFor(() => expect(moods(card)).toEqual(['idle']))
    await userEvent.setup().keyboard('{Meta>}k{/Meta}')
    const search = await screen.findByRole('dialog')
    await waitFor(() => expect(moods(search)).toEqual(['idle']))
  })
})
