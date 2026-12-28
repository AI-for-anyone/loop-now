import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { tasksPath } from '@/api/tasks'
import { routes } from '@/app/routes'
import { defaultProject, makeAgent, projectsUrl } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'
import { makeTaskDetail, taskListHandler } from '@/test/tasks'

const base = makeTaskDetail(defaultProject.id, defaultProject.name).task
const ann = makeAgent({ name: 'ann-dev' })
const bob = makeAgent({ name: 'bob-qa' })
const statuses: Schemas['TaskStatus'][] = ['running', 'blocked', 'completed', 'waiting', 'cancelled', 'preparing']

// count tasks numbered 1..count, the newest change first by number, cycling through the statuses and two Agents.
function makeTasks(count: number): Schemas['TaskSummary'][] {
  return Array.from({ length: count }, (_, index) => {
    const number = index + 1
    const agent = number % 2 ? ann : bob
    return {
      ...base,
      id: `00000000-0000-7000-8000-${String(number).padStart(12, '0')}`,
      number,
      title: `Task number ${number}`,
      status: statuses[index % statuses.length],
      reason: null,
      reasonCode: null,
      branch: number === 7 ? 'task/7-login-page' : null,
      currentAgentId: agent.id,
      currentNodes: [{ nodeRunId: `n${number}`, stepId: 'work', stepTitle: 'Work', agentId: agent.id, branch: null }],
      createdAt: new Date(Date.UTC(2026, 10, 1, 0, 0, number)).toISOString(),
      updatedAt: new Date(Date.UTC(2026, 10, 2, 0, 0, number)).toISOString(),
    }
  })
}

function setup(tasks: Schemas['TaskSummary'][] | (() => Schemas['TaskSummary'][]), search = '') {
  const seen: URLSearchParams[] = []
  server.use(
    ...baseHandlers([ann, bob]),
    http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })),
    taskListHandler(tasks, seen),
  )
  const view = renderRoutes(routes, `${tasksPath(defaultProject.name)}${search}`)
  return { ...view, seen, user: userEvent.setup() }
}

// Long lists with the left side beside them take their time to render while other tests run.
const slow = { timeout: 5000 }
const list = () => screen.findByRole('list', { name: 'Tasks' })
const numbers = async () => within(await list()).getAllByRole('listitem').map((row) => row.firstElementChild!.firstElementChild!.textContent!.replace('No.', ''))
const tabs = () => screen.getByRole('group', { name: 'Status filter' })
const pager = () => screen.getByRole('navigation', { name: 'Pages' })

describe('task list: URL, pages and filters', () => {
  it('reads the whole state from the URL and asks the server for exactly that, showing it in the controls', async () => {
    const search = `?status=active&agent=${ann.id}&q=number&sort=number&order=asc&page=2`
    // ann's tasks in progress are #1, #7, #13…: 67 of the 400, so page 2 starts with the 51st, #301.
    const { seen, router } = setup(makeTasks(400), search)
    await waitFor(async () => expect((await numbers())[0]).toBe('#301'), slow)
    const asked = seen.at(-1)!
    expect(asked.getAll('status')).toEqual(['preparing', 'running', 'waiting'])
    expect(Object.fromEntries([...asked].filter(([key]) => key !== 'status'))).toEqual({
      projectId: defaultProject.id, agentId: ann.id, q: 'number', sort: 'number', order: 'asc', page: '2', pageSize: '50',
    })
    expect(within(tabs()).getByRole('button', { name: /In progress/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('number')
    expect(screen.getByRole('combobox', { name: 'Sort' })).toHaveValue('number-asc')
    expect(screen.getByRole('button', { name: 'Responsible Agent: ann-dev' })).toBeInTheDocument()
    expect(within(pager()).getByRole('link', { name: 'Page 2' })).toHaveAttribute('aria-current', 'page')
    expect(router.state.location.search).toBe(search)
  })

  it('writes nothing for the defaults, and any filter change goes back to page 1', async () => {
    const { router, user } = setup(makeTasks(130))
    await waitFor(async () => expect((await numbers())[0]).toBe('#130'), slow)
    expect(router.state.location.search).toBe('')
    expect(pager()).toHaveTextContent('Page 1 of 3 · 130 tasks')
    await user.click(within(pager()).getByRole('link', { name: 'Next' }))
    await waitFor(() => expect(router.state.location.search).toBe('?page=2'))
    await waitFor(async () => expect((await numbers())[0]).toBe('#80'), slow)
    await user.click(within(tabs()).getByRole('button', { name: /Blocked/ }))
    await waitFor(() => expect(router.state.location.search).toBe('?status=blocked'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Sort' }), 'created-asc')
    await waitFor(() => expect(router.state.location.search).toBe('?status=blocked&sort=created&order=asc'))
    await waitFor(async () => expect((await numbers())[0]).toBe('#2'), slow)
  })

  it('page numbers: previous and next, the current page marked, gaps for the pages left out', async () => {
    const { router, user } = setup(makeTasks(1000), '?page=6')
    await waitFor(async () => expect((await numbers())[0]).toBe('#750'), slow)
    const nav = pager()
    expect(within(nav).getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual(['Previous', 'Page 1', 'Page 5', 'Page 6', 'Page 7', 'Page 20', 'Next'])
    expect(nav).toHaveTextContent('Page 6 of 20 · 1000 tasks')
    await user.click(within(nav).getByRole('link', { name: 'Page 20' }))
    await waitFor(() => expect(router.state.location.search).toBe('?page=20'))
    await waitFor(() => expect(within(pager()).getByText('Next').closest('[aria-disabled]')).toHaveAttribute('aria-disabled', 'true'))
    await user.click(within(pager()).getByRole('link', { name: 'Page 1' }))
    await waitFor(() => expect(router.state.location.search).toBe(''))
  })

  it('back and forward show the same list again', async () => {
    const { router, user } = setup(makeTasks(10))
    await waitFor(async () => expect(await numbers()).toHaveLength(10), slow)
    await user.click(within(tabs()).getByRole('button', { name: /Completed/ }))
    await waitFor(async () => expect(await numbers()).toEqual(['#9', '#3']), slow)
    await act(() => router.navigate(-1))
    await waitFor(async () => expect(await numbers()).toHaveLength(10), slow)
    expect(within(tabs()).getByRole('button', { name: /^All/ })).toHaveAttribute('aria-pressed', 'true')
    await act(() => router.navigate(1))
    await waitFor(async () => expect(await numbers()).toEqual(['#9', '#3']), slow)
  })

  it('a page emptied while open falls back to the last page that has rows', async () => {
    let tasks = makeTasks(120)
    const { router, client } = setup(() => tasks, '?page=3')
    await waitFor(async () => expect(await numbers()).toHaveLength(20), slow)
    // Thirty tasks go away (say, deleted with their project) and the page is read again.
    tasks = makeTasks(90)
    await act(() => client.invalidateQueries({ queryKey: ['taskList'] }))
    await waitFor(() => expect(router.state.location.search).toBe('?page=2'))
    await waitFor(async () => expect(await numbers()).toHaveLength(40), slow)
  })

  it('the search filters as you type after a pause, matches numbers and branches, and Esc clears it', async () => {
    const { router, user, seen } = setup(makeTasks(30))
    await waitFor(async () => expect(await numbers()).toHaveLength(30), slow)
    const box = screen.getByRole('searchbox', { name: 'Search tasks' })
    await user.type(box, '#12')
    await waitFor(() => expect(router.state.location.search).toBe('?q=%2312'))
    await waitFor(async () => expect(await numbers()).toEqual(['#12']), slow)
    // Only the finished text was asked for, not each letter.
    expect(seen.filter((params) => params.has('q')).map((params) => params.get('q'))).toEqual(['#12'])
    await user.clear(box)
    await user.type(box, 'login')
    await waitFor(async () => expect(await numbers()).toEqual(['#7']), slow)
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(box).toHaveValue('')
    await waitFor(() => expect(router.state.location.search).toBe(''))
    await waitFor(async () => expect(await numbers()).toHaveLength(30), slow)
  })

  it('nothing matching says so with Clear filters, which keeps the order', async () => {
    // Every blocked task (#2, #8) is bob's.
    const { router, user } = setup(makeTasks(12), `?status=blocked&agent=${ann.id}&sort=number&order=asc`)
    expect(await screen.findByText('No tasks match these filters.')).toBeVisible()
    expect(within(tabs()).getByRole('button', { name: /Blocked/ })).toHaveTextContent('Blocked0')
    expect(within(tabs()).getByRole('button', { name: /Cancelled/ })).toHaveTextContent('Cancelled2')
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(router.state.location.search).toBe('?sort=number&order=asc'))
    await waitFor(async () => expect((await numbers())[0]).toBe('#1'), slow)
  })

  it('the Agent menu lists the project Agents with their avatar marks and filters by the one picked', async () => {
    const { router, user } = setup(makeTasks(6))
    await waitFor(async () => expect(await numbers()).toHaveLength(6), slow)
    await user.click(screen.getByRole('button', { name: 'Responsible Agent: All Agents' }))
    const menu = await screen.findByRole('menu')
    const items = within(menu).getAllByRole('menuitemradio')
    expect(items.map((item) => item.textContent)).toEqual(['All Agents', 'ann-dev', 'bob-qa'])
    expect(items[0]).toHaveAttribute('aria-checked', 'true')
    expect(items[2].querySelector('[aria-hidden="true"]')).not.toBeNull()
    await user.click(items[2])
    await waitFor(() => expect(router.state.location.search).toBe(`?agent=${bob.id}`))
    await waitFor(async () => expect(await numbers()).toEqual(['#6', '#4', '#2']), slow)
  })
})

describe('task reasons', () => {
  it('a reason the platform wrote shows its short sentence with the full text in the tooltip; others show as written', async () => {
    const [coded, plain, unknown] = makeTasks(3)
    setup([
      { ...coded, status: 'blocked', reason: "The node's turn ended without submitting a result or leaving an open question.", reasonCode: 'turn_ended_without_result' },
      { ...plain, status: 'blocked', reason: 'Need the deploy key from a person', reasonCode: null },
      { ...unknown, status: 'cancelled', reason: 'Something new happened.', reasonCode: 'a_code_from_a_newer_server' as Schemas['TaskReasonCode'] },
    ])
    const sentence = await within(await list()).findByText('This step ended without a result or an open question')
    expect(sentence).toHaveAttribute('title', "The node's turn ended without submitting a result or leaving an open question.")
    expect(screen.queryByText("The node's turn ended without submitting a result or leaving an open question.")).not.toBeInTheDocument()
    expect(within(await list()).getByText('Need the deploy key from a person')).toBeVisible()
    expect(within(await list()).getByText('Something new happened.')).toBeVisible()
  })
})
