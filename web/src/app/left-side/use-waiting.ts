import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useInboxPending } from '@/api/console-inbox'
import { taskKeys } from '@/api/tasks'
import { useActiveTasks } from './use-active-tasks'
import { waitingThing, type WaitingThing } from './waiting'

// What waits for the person, and the card that is open for one of them: ⌘J opens the first, then the next. Text typed on a card is kept
// while the console is open. The card itself says when its thing was settled elsewhere (WaitingCard).
export function useWaiting(enabled: boolean) {
  const client = useQueryClient()
  const pending = useInboxPending().data
  const tasks = useActiveTasks(enabled).data
  const things = useMemo(
    () => (enabled ? (pending?.questions ?? []).map((item) => waitingThing(item, (id) => tasks?.byId.get(id)?.number)) : []),
    [enabled, pending, tasks],
  )
  const [open, setOpen] = useState<WaitingThing | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})

  // Something asks or was answered: the rows of its Agent and its task change at once, not with the next poll.
  const signature = things.map(({ id }) => id).join(' ')
  const known = useRef<string | null>(null)
  useEffect(() => {
    if (!pending) return
    if (known.current !== null && known.current !== signature) {
      void client.invalidateQueries({ queryKey: ['agents'] })
      void client.invalidateQueries({ queryKey: taskKeys.lists() })
    }
    known.current = signature
  }, [client, pending, signature])

  const show = useCallback((id: string) => setOpen(things.find((thing) => thing.id === id) ?? null), [things])
  const toggle = useCallback((id: string) => setOpen((current) => (current?.id === id ? null : (things.find((thing) => thing.id === id) ?? null))), [things])
  const next = useCallback(() => setOpen((current) => (things.length === 0 ? current : things[(things.findIndex(({ id }) => id === current?.id) + 1) % things.length])), [things])
  const close = useCallback(() => setOpen(null), [])
  const openId = open?.id
  const setDraft = useCallback((value: string) => openId !== undefined && setDrafts((all) => ({ ...all, [openId]: value })), [openId])
  return {
    things,
    open: things.find(({ id }) => id === openId) ?? open,
    show,
    toggle,
    next,
    close,
    draft: (openId !== undefined && drafts[openId]) || '',
    setDraft,
    taskOf: ({ item }: WaitingThing) => (item.message.task ? tasks?.byId.get(item.message.task.taskId) : undefined),
  }
}
