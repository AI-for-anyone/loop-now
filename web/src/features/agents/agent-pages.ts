import type { AgentTab } from '@/lib/scope'

const ending = /\/(chat|config|folder|inbox)$/
const agentPage = /^(\/p\/[^/]+|\/platform)\/agents\/[^/]+\/(chat|config|folder|inbox)$/

// Which of the Agent's pages an address is.
export const agentPageOf = (pathname: string): AgentTab => (ending.exec(pathname)?.[1] as AgentTab | undefined) ?? 'chat'

// The address of the Agent itself for any of its pages, else the address as it is: they share one panel.
export const agentPageRoot = (pathname: string): string => (agentPage.test(pathname) ? pathname.replace(ending, '') : pathname)

export const sameAgentPage = (a: string, b: string): boolean => agentPage.test(a) && agentPage.test(b) && agentPageRoot(a) === agentPageRoot(b)
