import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { Schemas } from '@/api/client'
import { useInboxPending } from '@/api/console-inbox'
import { taskKeys, useTaskNames } from '@/api/tasks'
import { useActiveTasks } from './use-active-tasks'
import { standsOn, waitingThing, type WaitingThing } from './waiting'

type Item = Schemas['InboxPendingItem']
const none: Item[] = []

// How long a message has to be read on the page it stands on before it is listed as well.
const READ_THERE_MS = 2000

// How far an answer to a message is; null when none was sent, or it was refused.
export type ReplyState = 'sending' | 'sent' | null

// The unread messages to list. Not an approval that ended unanswered (its reply was stopped): nothing waits any more, and its text is a
// sentence for the Agents. One that arrives while the page it stands on is shown is read there within a moment: it is listed only
// when that did not happen, so the block does not come and go.
function useListed(unread: Item[]): Item[] {
  const { pathname } = useLocation()
  const [due, setDue] = useState<ReadonlySet<string>>(new Set())
  const timers = useRef(new Map<string, number>())
  useEffect(() => {
    for (const { message } of unread) {
      if (timers.current.has(message.id)) continue
      const wait = standsOn(message, pathname) ? READ_THERE_MS : 0
      timers.current.set(message.id, window.setTimeout(() => setDue((all) => new Set(all).add(message.id)), wait))
    }
  }, [unread, pathname])
  useEffect(() => {
    const running = timers.current
    return () => {
      running.forEach((timer) => window.clearTimeout(timer))
      running.clear()
    }
  }, [])
  return useMemo(() => unread.filter(({ message }) => message.question?.kind !== 'permission' && (due.has(message.id) || !standsOn(message, pathname))), [unread, due, pathname])
}

// What waits for the person, and the card that is open for one of them: first what holds an Agent up, then what is only to be read.
// ⌘J opens the first, then the next. Text typed on a card is kept while the console is open, and so is that an answer to a message is on
// its way or was sent: it must not be sent twice. The card itself says when its thing was settled elsewhere (WaitingCard).
export function useWaiting(enabled: boolean) {
  const client = useQueryClient()
  const pending = useInboxPending().data
  const tasks = useActiveTasks(enabled).data
  const questions = (enabled && pending?.questions) || none
  const unread = useListed((enabled && pending?.unread) || none)
  // A step often writes with its last words, and its task then leaves the list of those under way.
  const names = useTaskNames(unread.flatMap(({ message }) => (message.task ? [message.task.taskId] : [])))
  const things = useMemo(() => {
    const taskOf = (id: string) => tasks?.byId.get(id) ?? names.get(id)
    return [...questions.map((item) => waitingThing(item, taskOf)), ...unread.map((item) => waitingThing(item, taskOf, 'message'))]
  }, [questions, unread, tasks, names])
  const [open, setOpen] = useState<WaitingThing | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [replies, setReplies] = useState<Record<string, ReplyState>>({})

  // Something asks or was answered: the rows of its Agent and its task change at once, not with the next poll.
  const signature = questions.map(({ message }) => message.id).join(' ')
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
  // A question that ended unread moves on to the messages; its card is still the question's, and closes.
  const listed = things.find(({ id, kind }) => id === openId && (kind === 'message') === (open?.kind === 'message'))
  const setDraft = useCallback((value: string) => openId !== undefined && setDrafts((all) => ({ ...all, [openId]: value })), [openId])
  const setReply = useCallback((state: ReplyState) => openId !== undefined && setReplies((all) => ({ ...all, [openId]: state })), [openId])
  return {
    things,
    open: listed ?? open,
    listed: listed !== undefined,
    show,
    toggle,
    next,
    close,
    draft: (openId !== undefined && drafts[openId]) || '',
    setDraft,
    reply: (openId !== undefined && replies[openId]) || null,
    setReply,
    taskOf: ({ item: { message } }: WaitingThing) => (message.task ? (tasks?.byId.get(message.task.taskId) ?? names.get(message.task.taskId)) : undefined),
  }
}
