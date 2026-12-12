import { taskInboxKeys, taskInboxProjection } from '@/api/task-inbox'
import { applyTaskNodeBackgroundEvent, taskNodeBackgroundKeys } from '@/api/background-tasks'
import { applyTaskNodePermissionEvent, taskNodePermissionKeys } from '@/api/permissions'
import { taskNodeQueueKeys, taskNodeQueueProjection } from '@/api/task-node-queue'
import { callStatsKeys } from '@/api/call-stats'
import { taskMessageProjection } from './message-projection'
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { connectProjectTaskEvents, connectTaskEvents, type TaskEvent, type ProjectTaskEvent } from '@/api/task-events'
import { nodeMessagesUnsupported } from '@/api/task-node-capability'
import { taskKeys } from '@/api/tasks'
import type { ConnectionState } from '@/api/events'
import { sleepProjections } from '@/features/sleep/projection'

// Decimal persistent event IDs are compared numerically, independently of event stream entry IDs.
export function acceptTaskEvent(previous: string, next: string) {
  return !previous || !/^\d+$/.test(next) || !/^\d+$/.test(previous) || BigInt(next) > BigInt(previous)
}
export function useTaskLive(id: string, project: boolean) {
  const client = useQueryClient()
  const [state, setState] = useState<ConnectionState>('connecting')
  useEffect(() => {
    let lastId = ''
    let stopped = false
    // A project's task change re-reads its cursor list (the project home page) and the numbered task lists with their counts.
    const keys = project ? [taskKeys.project(id), taskKeys.lists()] : [taskKeys.detail(id), taskKeys.messages(id), taskInboxKeys.records(id)]
    let dirty = false
    let refreshing = false
    let scheduled: ReturnType<typeof setTimeout> | undefined
    const calibrate = async () => {
      if (stopped || refreshing) return
      refreshing = true
      try {
        do {
          const alreadyFetching = keys.some(queryKey => client.isFetching({ queryKey }) > 0)
          dirty = false
          // Infinite-query refetch starts at the first cursor and revisits the
          // loaded range. Do not cancel/restart on each streaming event: a long
          // reply must not starve the authoritative HTTP read.
          await Promise.all(keys.map(queryKey => client.invalidateQueries({ queryKey }, { cancelRefetch: false })))
          // An event may have arrived while an initial read or load-more was
          // already running. Joining that old request is not a fresh calibration.
          if (alreadyFetching) dirty = true
        } while (dirty && !stopped)
      } finally { refreshing = false }
    }
    const refresh = () => {
      dirty = true
      if (stopped || refreshing || scheduled) return
      scheduled = setTimeout(() => { scheduled = undefined; void calibrate() }, 60)
    }
    const options = {
      onEvent: (event: TaskEvent | ProjectTaskEvent) => {
        if (event.type !== 'snapshot' && !acceptTaskEvent(lastId, event.id)) return
        lastId = event.id
        // The sidebar's running count: when a task changes (including new tasks), re-read that project's counts right away; also re-read
        // once after the project event stream reconnects, to catch changes made while disconnected.
        if (event.type === 'task.updated') void client.invalidateQueries({ queryKey: taskKeys.counts(event.data.task.projectId) }, { cancelRefetch: false })
        else if (project && event.type === 'snapshot') void client.invalidateQueries({ queryKey: taskKeys.counts(id) }, { cancelRefetch: false })
        if (!project && event.type === 'message.created' && taskMessageProjection(client).message(id, event.id, event.data)) return
        if (!project && event.type === 'task.inbox.updated' && taskInboxProjection(client).event(id, event.id, event.data)) return
        if (!project && event.type === 'task.node.queue.updated' && taskNodeQueueProjection(client).event(client, id, event.data)) return
        // A node's running background tasks are replaced whole, and its replies' records (which say how each one ended) are read again.
        if (!project && event.type === 'task.node.background_tasks.updated') {
          if (event.data.taskId !== id) return
          applyTaskNodeBackgroundEvent(client, id, event.data)
          void client.invalidateQueries({ queryKey: taskInboxKeys.timeline(id, event.data.nodeRunId) })
          return
        }
        // A model call of a node's turn was kept: that node's call figures are read again.
        if (!project && event.type === 'task.node.call.updated') {
          if (event.data.taskId !== id) return
          void client.invalidateQueries({ queryKey: callStatsKeys.node(id, event.data.nodeRunId) })
          return
        }
        // A node's context was compacted in one of its turns: its ring shows the context after it at once.
        if (!project && event.type === 'task.node.context.compacted') {
          if (event.data.taskId !== id) return
          void client.invalidateQueries({ queryKey: callStatsKeys.node(id, event.data.nodeRunId) })
          return
        }
        // A node's waiting permission requests are replaced whole; its run records say how each one was answered.
        if (!project && event.type === 'task.node.permission_requests.updated') {
          if (event.data.taskId !== id) return
          applyTaskNodePermissionEvent(client, id, event.data)
          void client.invalidateQueries({ queryKey: taskInboxKeys.timeline(id, event.data.nodeRunId) })
          return
        }
        // Queue events only carry changes; after a (re)connection snapshot, read each shown queue once.
        if (!project && event.type === 'snapshot') { taskMessageProjection(client).connection(id); taskInboxProjection(client).connection(id); void client.invalidateQueries({ queryKey: taskNodeQueueKeys.task(id) }); void client.invalidateQueries({ queryKey: taskNodeBackgroundKeys.task(id) }); void client.invalidateQueries({ queryKey: taskNodePermissionKeys.task(id) }); void client.invalidateQueries({ queryKey: callStatsKeys.task(id) }) }
        if (!project && event.type === 'sleep.updated') {
          const store = sleepProjections(client)
          if (!store.update(event.data, { task: id })) return
          const current = store.currentTask(id)
          if (current) client.setQueryData(taskKeys.detail(id), current)
        }
        if (!project && event.type === 'snapshot' && 'task' in event.data) client.setQueryData(taskKeys.detail(id), sleepProjections(client).task(event.data.task))
        if (!project && !event.type.startsWith('message.')) void client.invalidateQueries({ queryKey: ['taskNodeCapability', id], predicate: query => !nodeMessagesUnsupported(query.state.error) }, { cancelRefetch: false })
        void refresh()
      },
      onState: (next: ConnectionState) => { setState(next); if (next === 'open') void refresh() },
      onClosed: async () => true,
    }
    const stop = project ? connectProjectTaskEvents(id, options) : connectTaskEvents(id, options)
    const focus = () => { refresh(); if (!project) void client.invalidateQueries({ queryKey: ['taskNodeCapability', id] }, { cancelRefetch: false }) }
    window.addEventListener('focus', focus)
    return () => { stopped = true; if (scheduled) clearTimeout(scheduled); stop(); window.removeEventListener('focus', focus) }
  }, [client, id, project])
  return state
}

// Keeps the all-projects task list current: a task change in any of the projects (each project's task stream rides the
// console's one live connection) re-reads the numbered lists and their counts, once per burst of events; so does a
// (re)connection, which may have missed changes. Returns whether every stream is open.
export function useTaskListLive(projectIds: readonly string[]) {
  const client = useQueryClient()
  const [open, setOpen] = useState<Record<string, ConnectionState>>({})
  const ids = projectIds.join(',')
  useEffect(() => {
    if (!ids) return
    let scheduled: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      if (scheduled) return
      scheduled = setTimeout(() => {
        scheduled = undefined
        void client.invalidateQueries({ queryKey: taskKeys.lists() })
      }, 60)
    }
    const stops = ids.split(',').map((id) => {
      let lastId = ''
      return connectProjectTaskEvents(id, {
        onEvent: (event: ProjectTaskEvent) => {
          if (event.type !== 'snapshot' && !acceptTaskEvent(lastId, event.id)) return
          lastId = event.id
          if (event.type === 'task.updated') void client.invalidateQueries({ queryKey: taskKeys.counts(event.data.task.projectId) }, { cancelRefetch: false })
          if (event.type !== 'snapshot') refresh()
        },
        onState: (next: ConnectionState) => {
          setOpen((states) => ({ ...states, [id]: next }))
          if (next === 'open') refresh()
        },
        onClosed: async () => true,
      })
    })
    return () => {
      if (scheduled) clearTimeout(scheduled)
      for (const stop of stops) stop()
    }
  }, [client, ids])
  const states = projectIds.map((id) => open[id] ?? 'connecting')
  return states.every((state) => state === 'open') ? 'open' : states.some((state) => state === 'connecting') ? 'connecting' : 'reconnecting'
}
