import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TASK_LIST,
  pageWindow,
  readTaskListState,
  statusesOf,
  tabCount,
  taskListQuery,
  writeTaskListState,
} from './task-list-params'

const counts = { preparing: 1, running: 2, waiting: 3, blocked: 4, completed: 50, cancelled: 6 }

describe('task list URL state', () => {
  it('reads the defaults from an empty query and writes nothing for them', () => {
    const state = readTaskListState(new URLSearchParams(''))
    expect(state).toEqual(DEFAULT_TASK_LIST)
    expect(writeTaskListState(state).toString()).toBe('')
  })

  it('round-trips every field, writing only what differs from the defaults', () => {
    const search = 'status=active&project=alpha&agent=00000000-0000-7000-8000-000000000001&q=login+page&sort=number&order=asc&page=3'
    const state = readTaskListState(new URLSearchParams(search))
    expect(state).toEqual({
      status: 'active', project: 'alpha', agent: '00000000-0000-7000-8000-000000000001', q: 'login page', sort: 'number', order: 'asc', page: 3,
    })
    expect(writeTaskListState(state).toString()).toBe(search)
    expect(readTaskListState(writeTaskListState({ ...state, sort: 'updated', order: 'desc', page: 1 }))).toEqual({ ...state, sort: 'updated', order: 'desc', page: 1 })
    expect(writeTaskListState({ ...DEFAULT_TASK_LIST, sort: 'updated', order: 'asc' }).toString()).toBe('order=asc')
  })

  it('ignores values it does not know instead of failing', () => {
    expect(readTaskListState(new URLSearchParams('status=done&sort=title&order=up&page=0'))).toEqual(DEFAULT_TASK_LIST)
    expect(readTaskListState(new URLSearchParams('page=-2')).page).toBe(1)
    expect(readTaskListState(new URLSearchParams('page=2.5')).page).toBe(1)
    expect(readTaskListState(new URLSearchParams('page=100001')).page).toBe(100000)
  })

  it('keeps query parameters that are not part of the list', () => {
    const params = writeTaskListState({ ...DEFAULT_TASK_LIST, status: 'blocked' }, new URLSearchParams('page=4&foo=bar&q=old'))
    expect(params.toString()).toBe('foo=bar&status=blocked')
  })

  it('turns the state into the listTasks query', () => {
    expect(taskListQuery(DEFAULT_TASK_LIST, undefined)).toEqual({ sort: 'updated', order: 'desc', page: 1, pageSize: 50 })
    expect(
      taskListQuery({ status: 'active', project: 'alpha', agent: 'a1', q: '  #12 ', sort: 'created', order: 'asc', page: 2 }, 'p1'),
    ).toEqual({ projectId: 'p1', status: ['preparing', 'running', 'waiting'], agentId: 'a1', q: '#12', sort: 'created', order: 'asc', page: 2, pageSize: 50 })
    expect(taskListQuery({ ...DEFAULT_TASK_LIST, q: '   ' }, undefined)).not.toHaveProperty('q')
  })
})

describe('status tabs', () => {
  it('maps each tab to its statuses and its exact count', () => {
    expect(statusesOf('all')).toBeUndefined()
    expect(statusesOf('active')).toEqual(['preparing', 'running', 'waiting'])
    expect(statusesOf('cancelled')).toEqual(['cancelled'])
    expect(tabCount('all', counts)).toBe(66)
    expect(tabCount('active', counts)).toBe(6)
    expect(tabCount('blocked', counts)).toBe(4)
    expect(tabCount('completed', counts)).toBe(50)
    expect(tabCount('cancelled', counts)).toBe(6)
  })
})

describe('page numbers', () => {
  it('lists every page when there are few', () => {
    expect(pageWindow(1, 1)).toEqual([1])
    expect(pageWindow(3, 4)).toEqual([1, 2, 3, 4])
    expect(pageWindow(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it('keeps the first, the last and the neighbours of the current page, with gaps between', () => {
    expect(pageWindow(1, 20)).toEqual([1, 2, 'gap', 20])
    expect(pageWindow(6, 20)).toEqual([1, 'gap', 5, 6, 7, 'gap', 20])
    expect(pageWindow(3, 20)).toEqual([1, 2, 3, 4, 'gap', 20])
    expect(pageWindow(18, 20)).toEqual([1, 'gap', 17, 18, 19, 20])
    expect(pageWindow(20, 20)).toEqual([1, 'gap', 19, 20])
  })
})
