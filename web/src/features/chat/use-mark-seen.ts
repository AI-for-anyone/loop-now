import { useEffect, useRef, type RefObject } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { api, call, type Schemas } from '@/api/client'
import { isAtNewest } from './at-newest'

type Agents = Schemas['AgentListItem'][]

// Tells the server that the person has seen the conversation up to its newest ended reply: the window has the focus and the end of that
// reply is on screen. Its green or red mark on the left side then goes, here at once and in every other console with the next list.
// runId: the newest reply when it has ended, null while there is none (or newer ones are not loaded).
export function useMarkSeen(agentId: string, runId: string | null, container: RefObject<HTMLElement | null>, position: unknown) {
  const client = useQueryClient()
  const sent = useRef<string | null>(null)
  useEffect(() => {
    if (runId === null) return
    const check = () => {
      const el = container.current
      if (!el || sent.current === runId || document.visibilityState !== 'visible' || !document.hasFocus() || !isAtNewest(el)) return
      sent.current = runId
      call(api.POST('/agents/{agentId}/seen', { params: { path: { agentId } }, body: { runId } }))
        .then(() => {
          client.setQueriesData<Agents>({ queryKey: ['agents'] }, (list) =>
            Array.isArray(list) ? list.map((agent) => (agent.id === agentId && agent.activity.unseen && agent.activity.runId === runId ? { ...agent, activity: { ...agent.activity, unseen: false } } : agent)) : list,
          )
        })
        .catch(() => {
          // Only the mark on the left side depends on it; it is sent again the next time the conversation is looked at.
          if (sent.current === runId) sent.current = null
        })
    }
    check()
    const el = container.current
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    el?.addEventListener('scroll', check, { passive: true })
    return () => {
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
      el?.removeEventListener('scroll', check)
    }
  }, [agentId, runId, container, position, client])
}
