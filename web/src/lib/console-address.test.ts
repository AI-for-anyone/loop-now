import { matchRoutes, type RouteObject } from 'react-router'
import { describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import { isConsoleAddress } from './console-address'

// Every address the console's routes name, with a value for each parameter; an optional part once with and once without.
function addresses(list: RouteObject[], base = ''): string[] {
  return list.flatMap((route) => {
    if (route.path === '*') return []
    const path = route.path ? (route.path.startsWith('/') ? route.path : `${base}/${route.path}`) : base || '/'
    const filled = [path, path.replace(/\/:\w+\?/g, '')].map((one) => one.replace(/\*$/, 'chat').replace(/:(\w+)\??/g, 'x1').replace(/^\/\//, '/'))
    return [...new Set(filled), ...addresses(route.children ?? [], path === '/' ? '' : path)]
  })
}

describe('Addresses of the console', () => {
  it('knows every page there is', () => {
    const all = [...new Set(addresses(routes))]
    expect(all).toContain('/p/x1/agents/x1/chat')
    expect(all).toContain('/settings')
    expect(all).toContain('/drawings')
    expect(all).toContain('/drawings/x1')
    expect(all.filter((address) => !isConsoleAddress(address))).toEqual([])
    expect(all.filter((address) => !matchRoutes(routes, address))).toEqual([])
  })

  it.each(['/', '/drawings?project=x1', '/?project=loop-now', '/p/loop-now/tasks/1#run-2', '/p/%E9%A1%B9%E7%9B%AE', '/settings/', '/agents/1/chat?x=1'])('%s is one', (address) => {
    expect(isConsoleAddress(address)).toBe(true)
  })

  it.each(['report.html', './settings', '../p/x', 'p/loop-now', '/Users/me/notes.md', '/tmp/a.png', '/p', '/tasks/notes.md', '/settings/a/b/c.md', '/settingsx', '//example.com/p/x', '/\\example.com', '?project=x', ''])('%s is none', (address) => {
    expect(isConsoleAddress(address)).toBe(false)
  })
})
