import { useEffect } from 'react'
import { useSearchParams } from 'react-router'
import type { Schemas } from '@/api/client'
import { useTaskList } from '@/api/tasks'
import { readTaskListState, taskListQuery, writeTaskListState, type TaskListState } from './task-list-params'

// The state of a task list page, kept in the URL query (so refresh, back/forward and a shared link show the same list),
// and the page of tasks it reads. fixedProject limits the list to one project (the project's tasks page); without it the
// list covers every project, and the `project` parameter names one by name once projects are known.
export function useTaskListView(fixedProject: Schemas['Project'] | undefined, projects: Schemas['Project'][] | undefined) {
  const [params, setParams] = useSearchParams()
  const state = readTaskListState(params)
  const selectedProject = fixedProject ? undefined : projects?.find((project) => project.name === state.project)
  const projectId = fixedProject?.id ?? selectedProject?.id
  // A list limited to a named project waits for the projects, so it does not flash every project's tasks first.
  const ready = Boolean(fixedProject) || !state.project || projects !== undefined
  const query = useTaskList(taskListQuery(state, projectId), ready)

  // Any change of filter or order goes back to page 1 unless it names a page. Discrete choices add a history entry;
  // typing in the search box replaces the current one.
  const update = (patch: Partial<TaskListState>, options: { replace?: boolean } = {}) => {
    setParams((previous) => writeTaskListState({ ...readTaskListState(previous), page: 1, ...patch }, previous), { replace: options.replace })
  }
  // The URL of a page of the current list, for page links.
  const pageHref = (page: number) => {
    const search = writeTaskListState({ ...state, page }, params).toString()
    return search ? `?${search}` : '?'
  }

  const pagesOf = (page: Schemas['TaskListPage']) => Math.max(1, Math.ceil(page.total / page.pageSize))
  // The pages of what is shown, which is the previous page while the next one loads.
  const pages = query.data ? pagesOf(query.data) : 1
  // A page emptied while it was open (tasks finished or were filtered away) falls back to the last page that has rows.
  const settled = query.isPlaceholderData ? undefined : query.data
  const fallback = settled && settled.tasks.length === 0 && settled.total > 0 && state.page > pagesOf(settled) ? pagesOf(settled) : null
  useEffect(() => {
    if (fallback === null) return
    setParams((previous) => writeTaskListState({ ...readTaskListState(previous), page: fallback }, previous), { replace: true })
  }, [fallback, setParams])

  const filtered = state.status !== 'all' || state.agent !== '' || state.q.trim() !== '' || (!fixedProject && state.project !== '')
  // Clear filters keeps the order.
  const clear = () => update({ status: 'all', agent: '', q: '', project: fixedProject ? state.project : '' })
  return { state, update, pageHref, query, selectedProject, filtered, clear, pages }
}

export type TaskListView = ReturnType<typeof useTaskListView>
