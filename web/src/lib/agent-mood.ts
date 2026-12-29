import type { Schemas } from '@/api/client'
import type { AgentMood } from '@/components/AgentAvatar'

// The face of an Agent of a list, about its own conversation as its row is: waiting for the person first, then at work, then a finished
// reply the person has not seen, then asleep. A failed reply has no face of its own; the row says it. What it does in tasks changes
// nothing here.
export function agentMood({ activity, busy, sleep }: Pick<Schemas['AgentListItem'], 'activity' | 'busy' | 'sleep'>): AgentMood {
  if (activity.state === 'waiting') return 'wait'
  if (busy || activity.state === 'busy') return 'busy'
  if (activity.state === 'done' && activity.unseen) return 'happy'
  return sleep?.state === 'sleeping' ? 'sleep' : 'idle'
}
