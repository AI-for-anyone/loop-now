import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { tasksPath } from '@/api/tasks'
import { routes } from '@/app/routes'
import { apiUrl, defaultProject, makeProject, projectsUrl } from '@/test/api'
import { FakeEventSource } from '@/test/fake-event-source'
import { usagePage } from '@/test/overview'
import { projectBackend } from '@/test/projects'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { actAsPhone, baseHandlers, openPhoneDrawer, sidebar } from '@/test/shell'
import { makeTaskDetail, taskListHandler } from '@/test/tasks'

const folderPath = `/p/${encodeURIComponent(defaultProject.name)}/folder`
const tasksLink = (nav: HTMLElement = sidebar()) => within(nav).getByRole('link', { name: /^Tasks/ })
const noPending: Schemas['InboxPending'] = { questions: [], unread: [], byAgent: [], byTask: [] }

// Counts endpoint: returns a mutable count and records how many times it was read.
function counts(initial: Schemas['TaskCounts'], pending: Schemas['InboxPending'] = noPending) {
  const state = { value: initial, reads: 0 }
  server.use(
    ...baseHandlers([]),
    http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })),
    http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(pending)),
    http.get(apiUrl(`/projects/${defaultProject.id}/tasks/counts`), () => {
      state.reads++
      return HttpResponse.json(state.value)
    }),
  )
  return state
}

// One task running, three waiting for a reply and one blocked: four in progress.
function fourInProgress() {
  server.use(
    ...projectBackend({ projects: [defaultProject] }).handlers,
    http.get(apiUrl(`/projects/${defaultProject.id}/local-directories`), () => HttpResponse.json({ revision: 1, directories: [] })),
    http.get(apiUrl(`/projects/${defaultProject.id}/tasks/counts`), () =>
      HttpResponse.json({ preparing: 0, running: 1, waiting: 3, blocked: 1 }),
    ),
    http.get(apiUrl(`/projects/${defaultProject.id}/tasks`), () => HttpResponse.json({ tasks: [], nextCursor: null })),
    // The tasks pages count from the list itself: the same tasks the counts above describe.
    taskListHandler(
      (['running', 'waiting', 'waiting', 'waiting', 'blocked'] as const).map((status, index) => ({
        ...makeTaskDetail(defaultProject.id, defaultProject.name).task,
        id: `00000000-0000-7000-8000-00000000b00${index}`,
        number: index + 1,
        status,
      })),
    ),
    http.get(apiUrl('/inbox/pending'), () => HttpResponse.json(noPending)),
    http.get(apiUrl('/usage'), () => HttpResponse.json(usagePage([]))),
  )
}

// Only the drawer of the phone has it; on a computer the left side lists the tasks themselves.
describe('in-progress count next to “Tasks” in the phone drawer', () => {
  beforeEach(() => actAsPhone())

  it('counts preparing, running and waiting for a reply, not blocked; screen readers read how many run and how many wait', async () => {
    counts({ preparing: 2, running: 3, waiting: 4, blocked: 1 })
    renderRoutes(routes, folderPath)
    await openPhoneDrawer(userEvent.setup())
    await waitFor(() => expect(tasksLink()).toHaveAccessibleName(/^Tasks\s*9 tasks in progress \(5 running, 4 waiting for a reply\)$/))
    expect(within(tasksLink()).getByText('9')).toHaveAttribute('aria-hidden', 'true')
  })

  it('shows when the tasks only wait for a reply', async () => {
    counts({ preparing: 0, running: 0, waiting: 2, blocked: 0 })
    renderRoutes(routes, folderPath)
    await openPhoneDrawer(userEvent.setup())
    await waitFor(() => expect(tasksLink()).toHaveAccessibleName(/^Tasks\s*2 tasks in progress \(2 waiting for a reply\)$/))
  })

  it('not shown when no task is in progress, even with blocked tasks', async () => {
    const state = counts({ preparing: 0, running: 0, waiting: 0, blocked: 1 })
    renderRoutes(routes, folderPath)
    await openPhoneDrawer(userEvent.setup())
    await waitFor(() => expect(state.reads).toBeGreaterThan(0))
    expect(tasksLink()).toHaveAccessibleName('Tasks')
    expect(tasksLink().textContent).toBe('Tasks')
  })

  it('the in-progress count comes before the “Needs your reply” sticker when both show', async () => {
    counts(
      { preparing: 0, running: 2, waiting: 0, blocked: 0 },
      { questions: [], unread: [], byAgent: [], byTask: [{ taskId: crypto.randomUUID(), projectId: defaultProject.id, questions: 1, unread: 0 }] },
    )
    renderRoutes(routes, folderPath)
    await openPhoneDrawer(userEvent.setup())
    const link = await waitFor(() => {
      const found = tasksLink()
      expect(found).toHaveTextContent('2 tasks in progress (2 running)')
      expect(found).toHaveTextContent('Needs your reply')
      return found
    })
    const active = within(link).getByText('2 tasks in progress (2 running)'), pending = within(link).getByText(/Needs your reply/, { selector: '.sr-only' })
    expect(active.compareDocumentPosition(pending) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('rereads at once when the tasks page receives a task change, without waiting for the periodic refresh', async () => {
    const state = counts({ preparing: 0, running: 1, waiting: 0, blocked: 0 })
    const detail = makeTaskDetail(defaultProject.id, defaultProject.name)
    server.use(http.get(apiUrl(`/projects/${defaultProject.id}/tasks`), () => HttpResponse.json({ tasks: [detail.task], nextCursor: null })))
    renderRoutes(routes, tasksPath(defaultProject.name))
    await openPhoneDrawer(userEvent.setup())
    act(() => FakeEventSource.instances.forEach((source) => source.open()))
    await waitFor(() => expect(tasksLink()).toHaveAccessibleName(/^Tasks\s*1 task in progress \(1 running\)$/))

    state.value = { preparing: 0, running: 0, waiting: 0, blocked: 0 }
    const stream = FakeEventSource.instances.find((source) => source.url.endsWith(`/projects/${defaultProject.id}/tasks/events`))!
    act(() => stream.emit('task.updated', { task: { ...detail.task, status: 'completed', version: detail.task.version + 1 } }, '9'))
    // The periodic refresh follows the Agent list's interval (several seconds), so an update
    // within waitFor's default 1 second can only come from a re-read triggered by the event.
    await waitFor(() => expect(tasksLink()).toHaveAccessibleName('Tasks'))
  })

  it('adds up the tasks in progress across all projects even while on global pages like /settings', async () => {
    const second = makeProject({ name: 'other-project' })
    server.use(
      ...baseHandlers([]),
      http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject, second] })),
      http.get(apiUrl(`/projects/${defaultProject.id}/tasks/counts`), () =>
        HttpResponse.json({ preparing: 0, running: 2, waiting: 0, blocked: 0 }),
      ),
      http.get(apiUrl(`/projects/${second.id}/tasks/counts`), () =>
        HttpResponse.json({ preparing: 0, running: 0, waiting: 3, blocked: 1 }),
      ),
    )
    renderRoutes(routes, '/settings')
    await openPhoneDrawer(userEvent.setup())
    await waitFor(() => expect(tasksLink()).toHaveAccessibleName(/^Tasks\s*5 tasks in progress \(2 running, 3 waiting for a reply\)$/))
  })

  it('shows the number the pages show', async () => {
    fourInProgress()
    renderRoutes(routes, '/tasks')
    await openPhoneDrawer(userEvent.setup())
    await waitFor(() => expect(tasksLink()).toHaveAccessibleName(/^Tasks\s*4 tasks in progress \(1 running, 3 waiting for a reply\)$/))
  })
})

describe('in-progress count on the pages', () => {
  it('the project home page, the project tasks page and the all-tasks page show the same number in progress', async () => {
    fourInProgress()
    const home = renderRoutes(routes, `/p/${encodeURIComponent(defaultProject.name)}`)
    const card = within(await screen.findByRole('region', { name: 'Project summary' })).getByRole('link', { name: /Active tasks/ })
    await waitFor(() => expect(card.lastElementChild).toHaveTextContent(/^4$/))
    home.unmount()

    const projectTasks = renderRoutes(routes, tasksPath(defaultProject.name))
    const header = (await screen.findByRole('heading', { level: 1, name: 'Tasks' })).closest('header')!
    await waitFor(() => expect(within(header).getByText('in progress').previousElementSibling).toHaveTextContent(/^4$/))
    projectTasks.unmount()

    renderRoutes(routes, '/tasks')
    const filters = await screen.findByRole('group', { name: 'Status filter' })
    await waitFor(() => expect(within(filters).getByRole('button', { name: /In progress/ })).toHaveTextContent(/^In progress4$/))
  })
})
