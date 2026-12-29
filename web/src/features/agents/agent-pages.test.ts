import { describe, expect, it } from 'vitest'
import { agentPageOf, agentPageRoot, sameAgentPage } from './agent-pages'

describe("An Agent's addresses", () => {
  it('say which of its pages they are; the Agent itself is its conversation', () => {
    expect(agentPageOf('/p/shop/agents/a1/config')).toBe('config')
    expect(agentPageOf('/platform/agents/a1/inbox')).toBe('inbox')
    expect(agentPageOf('/p/shop/agents/a1')).toBe('chat')
  })

  it('of one Agent share one root, so its pages share one panel; other addresses are their own', () => {
    for (const page of ['chat', 'config', 'folder', 'inbox']) expect(agentPageRoot(`/p/data%20lab/agents/a1/${page}`)).toBe('/p/data%20lab/agents/a1')
    for (const path of ['/p/shop/folder', '/p/shop/tasks/t1', '/platform/agents', '/']) expect(agentPageRoot(path)).toBe(path)
    expect(sameAgentPage('/p/shop/agents/a1/chat', '/p/shop/agents/a1/config')).toBe(true)
    expect(sameAgentPage('/p/shop/agents/a1/chat', '/p/shop/agents/a2/chat')).toBe(false)
    expect(sameAgentPage('/p/shop', '/p/shop')).toBe(false)
  })
})
