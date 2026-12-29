import { useState } from 'react'
import { useLocation, type Location } from 'react-router'
import { agentPageOf } from '@/features/agents/agent-pages'

// The address of the conversation. While the window's address is for a moment that of another page, on its way into the panel beside it
// (AgentPage), it is still the one before.
export function useChatLocation(): Location {
  const location = useLocation()
  const [own, setOwn] = useState(location)
  const page = agentPageOf(location.pathname)?.page
  const passing = page !== undefined && page !== null && page !== 'chat'
  if (!passing && own !== location) setOwn(location)
  return passing ? own : location
}
