import type { Schemas } from '@/api/client'

// The text that search matches against: the display name, plus the address when the server provides one.
function searchableText(agent: Schemas['AgentListItem']): string[] {
  const address = 'address' in agent && typeof agent.address === 'string' ? [agent.address] : []
  return [agent.name, ...address]
}

// Case-insensitive substring match; the search term is trimmed of leading and trailing whitespace. An empty term matches everything.
export function matchesAgent(agent: Schemas['AgentListItem'], search: string): boolean {
  const keyword = search.trim().toLowerCase()
  return keyword === '' || searchableText(agent).some((entry) => entry.toLowerCase().includes(keyword))
}
