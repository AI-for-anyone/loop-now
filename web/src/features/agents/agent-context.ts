import { useOutletContext } from 'react-router'
import type { Schemas } from '@/api/client'

// The state shown by the status sticker in the header: whether the Agent is busy, the phase text of the current run (null when no run is
// in progress), and which kind of request is waiting for the person.
export interface AgentStickerState {
  busy: boolean
  phase: string | null
  asks: Schemas['PermissionRequest']['kind'] | null
  sleep?: Schemas['SleepInfo'] | null
}

// The Agent detail page passes the current Agent to its conversation and to its pages beside it through the route outlet.
// Once the conversation receives a snapshot, it hands the live status to the header with reportLiveStatus; when it is left it passes
// null, and the header goes back to the polled status.
export interface AgentOutletContext {
  agent: Schemas['Agent']
  reportLiveStatus: (state: AgentStickerState | null) => void
}

export function useAgentContext() {
  return useOutletContext<AgentOutletContext>()
}
