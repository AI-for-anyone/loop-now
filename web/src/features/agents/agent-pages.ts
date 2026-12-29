import type { AgentTab } from '@/lib/scope'

const agentAddress = /^(\/(?:p\/[^/]+|platform)\/agents\/([^/]+))(?:\/(chat|config|folder|inbox|terminal))?\/?$/

export interface AgentPageAddress {
  // The address of the Agent itself.
  root: string
  agentId: string
  // Null for the Agent's own address, which leads to its conversation.
  page: AgentTab | null
}

// Which Agent an address is about, and which of its pages; null for any other address.
export function agentPageOf(pathname: string): AgentPageAddress | null {
  const match = agentAddress.exec(pathname)
  return match && { root: match[1], agentId: match[2], page: (match[3] as AgentTab | undefined) ?? null }
}

// Whose panel an address has: the pages of an Agent share one, also after its project got another name; any other address has its own.
export function panelKey(pathname: string): string {
  const agent = agentPageOf(pathname)
  return agent ? `agent:${agent.agentId}` : pathname
}

export function sameAgent(a: string, b: string): boolean {
  const agent = agentPageOf(a)
  return agent !== null && agent.agentId === agentPageOf(b)?.agentId
}
