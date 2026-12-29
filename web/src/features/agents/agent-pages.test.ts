import { describe, expect, it } from 'vitest'
import { agentPageOf, panelKey, sameAgent } from './agent-pages'

describe("An Agent's addresses", () => {
  it('say which Agent and which of its pages they are, also with a slash at the end', () => {
    expect(agentPageOf('/p/data%20lab/agents/a1/config')).toEqual({ root: '/p/data%20lab/agents/a1', agentId: 'a1', page: 'config' })
    expect(agentPageOf('/platform/agents/a1/inbox/')).toEqual({ root: '/platform/agents/a1', agentId: 'a1', page: 'inbox' })
    expect(agentPageOf('/p/shop/agents/a1/terminal')).toEqual({ root: '/p/shop/agents/a1', agentId: 'a1', page: 'terminal' })
    for (const own of ['/p/shop/agents/a1', '/p/shop/agents/a1/']) expect(agentPageOf(own)).toEqual({ root: '/p/shop/agents/a1', agentId: 'a1', page: null })
    for (const other of ['/', '/p/shop', '/p/shop/agents', '/platform/agents', '/p/shop/tasks/t1', '/p/shop/agents/a1/other']) expect(agentPageOf(other)).toBeNull()
  })

  it('share one panel, whatever the project is called; other addresses have their own', () => {
    for (const path of ['/p/shop/agents/a1', '/p/shop/agents/a1/chat', '/p/shop/agents/a1/folder', '/p/another%20name/agents/a1/chat']) expect(panelKey(path)).toBe('agent:a1')
    expect(panelKey('/platform/agents/a2/chat')).toBe('agent:a2')
    for (const path of ['/p/shop/folder', '/p/shop/tasks/t1', '/']) expect(panelKey(path)).toBe(path)
  })

  it('are of the same Agent or not', () => {
    expect(sameAgent('/p/shop/agents/a1/chat', '/p/shop/agents/a1/config')).toBe(true)
    expect(sameAgent('/p/shop/agents/a1/chat', '/p/another%20name/agents/a1')).toBe(true)
    expect(sameAgent('/p/shop/agents/a1/chat', '/p/shop/agents/a2/chat')).toBe(false)
    expect(sameAgent('/p/shop', '/p/shop')).toBe(false)
  })
})
