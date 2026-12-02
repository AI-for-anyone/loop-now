import { describe, expect, it, vi } from 'vitest'
import worker, { isRelayPath, type Env } from '../src/index'

// A binding that records what it was asked and answers with its own name.
function fakeBinding(name: string) {
  const requests: Request[] = []
  return {
    requests,
    fetch: vi.fn(async (request: Request) => {
      requests.push(request)
      return new Response(`from ${name}`, { status: 200, headers: { 'X-From': name } })
    })
  }
}

function setup() {
  const assets = fakeBinding('assets')
  const relay = fakeBinding('relay')
  const env: Env = { ASSETS: assets, RELAY: relay }
  return { assets, relay, env }
}

describe('isRelayPath', () => {
  it.each([
    '/computers',
    '/computers/',
    '/computers/anything',
    '/open/1b0c7e8e-3f4b-4c1a-8f5e-2a9d6b7c8d90',
    '/open/a/b',
    '/open/',
    '/api/hosts',
    '/api/open/abc',
    '/api/',
    '/healthz'
  ])('sends %s to the relay', (path) => {
    expect(isRelayPath(path)).toBe(true)
  })

  it.each([
    '/',
    '/zh/',
    '/guide/getting-started',
    '/install.md',
    '/404.html',
    '/favicon.ico',
    '/computers.html',
    '/computersx',
    '/zh/computers',
    '/open',
    '/opener',
    '/api',
    '/apis/x',
    '/healthz/',
    '/healthzz',
    '/Computers'
  ])('keeps %s on the site', (path) => {
    expect(isRelayPath(path)).toBe(false)
  })
})

describe('fetch', () => {
  it('hands a relay request to the relay unchanged: method, address, query, headers and body', async () => {
    const { assets, relay, env } = setup()
    const request = new Request('https://loop-now.app/api/open/abc?from=list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer t', Cookie: '__session=s' },
      body: JSON.stringify({ hello: 'relay' })
    })

    const response = await worker.fetch(request, env)

    expect(await response.text()).toBe('from relay')
    expect(response.headers.get('X-From')).toBe('relay')
    expect(assets.fetch).not.toHaveBeenCalled()
    expect(relay.requests).toHaveLength(1)
    const sent = relay.requests[0]!
    // The very request the site received, so nothing about it can change on the way.
    expect(sent).toBe(request)
    expect(sent.method).toBe('POST')
    expect(sent.url).toBe('https://loop-now.app/api/open/abc?from=list')
    expect(sent.headers.get('Authorization')).toBe('Bearer t')
    expect(sent.headers.get('Cookie')).toBe('__session=s')
    expect(await sent.text()).toBe('{"hello":"relay"}')
  })

  it.each(['/computers', '/computers?lang=zh', '/open/abc', '/healthz'])('sends GET %s to the relay', async (path) => {
    const { assets, relay, env } = setup()
    const response = await worker.fetch(new Request(`https://loop-now.app${path}`), env)
    expect(await response.text()).toBe('from relay')
    expect(relay.fetch).toHaveBeenCalledTimes(1)
    expect(assets.fetch).not.toHaveBeenCalled()
  })

  it('returns the relay response as it is, error statuses and headers included', async () => {
    const { env } = setup()
    env.RELAY = {
      fetch: async () =>
        new Response('nope', { status: 404, headers: { 'Content-Security-Policy': "default-src 'none'", 'Set-Cookie': 'a=b' } })
    }
    const response = await worker.fetch(new Request('https://loop-now.app/open/missing'), env)
    expect(response.status).toBe(404)
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'")
    expect(response.headers.get('Set-Cookie')).toBe('a=b')
  })

  it('answers 502 when the relay cannot be reached', async () => {
    const { env } = setup()
    env.RELAY = {
      fetch: async () => {
        throw new Error('service binding failed')
      }
    }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await worker.fetch(new Request('https://loop-now.app/computers'), env)
    expect(response.status).toBe(502)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.text()).toMatch(/relay/i)
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })

  it.each(['/', '/zh/', '/guide/getting-started', '/no-such-page', '/computers.html'])(
    'gives %s to the static assets (the site, or its 404 page)',
    async (path) => {
      const { assets, relay, env } = setup()
      const request = new Request(`https://loop-now.app${path}`)
      const response = await worker.fetch(request, env)
      expect(await response.text()).toBe('from assets')
      expect(assets.requests[0]).toBe(request)
      expect(relay.fetch).not.toHaveBeenCalled()
    }
  )
})
