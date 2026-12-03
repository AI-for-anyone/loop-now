import { afterEach, describe, expect, it, vi } from 'vitest'
import worker, { type Context, type Env, isHomePath, isRangePath, isRelayPath, matches } from '../src/index'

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

// Each setup has its own release source, so the Worker's lookups (one per source, kept between requests) start empty.
let sources = 0

function setup() {
  const assets = fakeBinding('assets')
  const relay = fakeBinding('relay')
  const env: Env = {
    ASSETS: assets,
    RELAY: relay,
    LATEST_RELEASE_URL: `https://github.test/${++sources}/releases/latest`
  }
  const pending: Promise<unknown>[] = []
  const ctx: Context = { waitUntil: (promise) => void pending.push(promise) }
  return { assets, relay, env, ctx, pending }
}

// GitHub and the Cache API as the Worker finds them in the runtime: globals.
function stubRuntime(github: () => Response | Promise<Response>) {
  const fetch = vi.fn(async (_: Request) => github())
  const entries = new Map<string, Response>()
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('caches', {
    default: {
      match: async (key: Request) => entries.get(key.url)?.clone(),
      put: async (key: Request, response: Response) => void entries.set(key.url, response)
    }
  })
  return { fetch }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('matches', () => {
  // Cloudflare's rule: "*" is any run of characters, "/" included, and the pattern covers the whole path.
  it.each([
    ['/healthz', '/healthz', true],
    ['/healthz', '/healthz/', false],
    ['/open/*', '/open/', true],
    ['/open/*', '/open/a/b', true],
    ['/open/*', '/open', false],
    ['/home/*.mp4', '/home/intro-en.mp4', true],
    ['/home/*.mp4', '/home/a/b.mp4', true],
    ['/home/*.mp4', '/home/intro-en.mp4.webp', false],
    ['/home/*.mp4', '/zh/home/intro.mp4', false],
    ['/a.b', '/axb', false]
  ])('%s against %s: %s', (pattern, path, want) => {
    expect(matches(pattern, path)).toBe(want)
  })
})

describe('isRangePath', () => {
  it('covers the intro videos only', () => {
    expect(isRangePath('/home/intro-en.mp4')).toBe(true)
    expect(isRangePath('/home/intro-zh.mp4')).toBe(true)
    expect(isRangePath('/home/intro-en.webp')).toBe(false)
    expect(isRangePath('/assets/app.js')).toBe(false)
  })
})

describe('isHomePath', () => {
  it('covers the two home pages only', () => {
    expect(isHomePath('/')).toBe(true)
    expect(isHomePath('/zh/')).toBe(true)
    expect(isHomePath('/zh')).toBe(false)
    expect(isHomePath('/zh/guide/getting-started')).toBe(false)
    expect(isHomePath('/index.html')).toBe(false)
  })
})

describe('isRelayPath', () => {
  it.each([
    '/computers',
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
    '/computers/',
    '/computers/anything',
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
    const { assets, relay, env, ctx } = setup()
    const request = new Request('https://loop-now.app/api/open/abc?from=list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer t', Cookie: '__session=s' },
      body: JSON.stringify({ hello: 'relay' })
    })

    const response = await worker.fetch(request, env, ctx)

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

  it.each(['/computers', '/computers?__clerk_db_jwt=x', '/open/abc', '/api/hosts', '/healthz'])('sends GET %s to the relay', async (path) => {
    const { assets, relay, env, ctx } = setup()
    const response = await worker.fetch(new Request(`https://loop-now.app${path}`), env, ctx)
    expect(await response.text()).toBe('from relay')
    expect(relay.fetch).toHaveBeenCalledTimes(1)
    expect(assets.fetch).not.toHaveBeenCalled()
  })

  it('returns the relay response as it is, error statuses and headers included', async () => {
    const { env, ctx } = setup()
    env.RELAY = {
      fetch: async () =>
        new Response('nope', { status: 404, headers: { 'Content-Security-Policy': "default-src 'none'", 'Set-Cookie': 'a=b' } })
    }
    const response = await worker.fetch(new Request('https://loop-now.app/open/missing'), env, ctx)
    expect(response.status).toBe(404)
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'")
    expect(response.headers.get('Set-Cookie')).toBe('a=b')
  })

  it('answers 502 when the relay cannot be reached', async () => {
    const { env, ctx } = setup()
    env.RELAY = {
      fetch: async () => {
        throw new Error('service binding failed')
      }
    }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await worker.fetch(new Request('https://loop-now.app/computers'), env, ctx)
    expect(response.status).toBe(502)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.text()).toMatch(/relay/i)
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })

  it.each([
    ['/computers/', 'https://loop-now.app/computers'],
    ['/computers/?__clerk_db_jwt=x&lang=zh', 'https://loop-now.app/computers?__clerk_db_jwt=x&lang=zh']
  ])('moves %s to /computers for good, keeping the query (the relay matches /computers exactly)', async (path, location) => {
    const { assets, relay, env, ctx } = setup()
    const response = await worker.fetch(new Request(`https://loop-now.app${path}`), env, ctx)
    expect(response.status).toBe(308)
    expect(response.headers.get('Location')).toBe(location)
    expect(relay.fetch).not.toHaveBeenCalled()
    expect(assets.fetch).not.toHaveBeenCalled()
  })

  it('answers byte ranges of the intro videos itself, from the whole file the assets give', async () => {
    const { assets, relay, env, ctx } = setup()
    const response = await worker.fetch(new Request('https://loop-now.app/home/intro-en.mp4', { headers: { Range: 'bytes=0-3' } }), env, ctx)
    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe('bytes 0-3/11')
    expect(await response.text()).toBe('from')
    expect(assets.requests[0]!.headers.get('Range')).toBeNull()
    expect(relay.fetch).not.toHaveBeenCalled()
  })

  it.each(['/guide/getting-started', '/zh/guide/getting-started', '/no-such-page', '/index.html', '/zh', '/computers.html', '/computers/x', '/favicon.ico', '/home/intro-en.webp'])(
    'gives %s to the static assets (the site, or its 404 page)',
    async (path) => {
      const { assets, relay, env, ctx } = setup()
      const request = new Request(`https://loop-now.app${path}`)
      const response = await worker.fetch(request, env, ctx)
      expect(await response.text()).toBe('from assets')
      expect(assets.requests[0]).toBe(request)
      expect(relay.fetch).not.toHaveBeenCalled()
    }
  )

  // The home pages with a live release go through HTMLRewriter, which only the Workers runtime has: test/worker.test.ts.
  it.each(['/', '/zh/'])('gives %s to the static assets unchanged while no release is known', async (path) => {
    const { assets, relay, env, ctx } = setup()
    stubRuntime(() => new Response('down', { status: 503 }))
    const request = new Request(`https://loop-now.app${path}`, { headers: { 'If-None-Match': '"abc"' } })
    const response = await worker.fetch(request, env, ctx)
    expect(await response.text()).toBe('from assets')
    expect(assets.requests[0]).toBe(request)
    expect(relay.fetch).not.toHaveBeenCalled()
  })

  it('answers /version.json with the latest release, fetched from the source in wrangler.jsonc', async () => {
    const { assets, relay, env, ctx } = setup()
    const github = stubRuntime(() => Response.json({ tag_name: 'v0.4.0', draft: false, prerelease: false }))
    const response = await worker.fetch(new Request('https://loop-now.app/version.json'), env, ctx)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toMatch(/^application\/json/)
    expect(response.headers.get('Cache-Control')).toMatch(/max-age=\d+/)
    expect(await response.json()).toEqual({ release: 'v0.4.0' })
    expect(github.fetch.mock.calls[0]![0].url).toBe(env.LATEST_RELEASE_URL)
    expect(assets.fetch).not.toHaveBeenCalled()
    expect(relay.fetch).not.toHaveBeenCalled()
  })

  it('answers /version.json with null while no release is known', async () => {
    const { env, ctx } = setup()
    stubRuntime(() => {
      throw new Error('offline')
    })
    const response = await worker.fetch(new Request('https://loop-now.app/version.json'), env, ctx)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ release: null })
  })

  it('answers HEAD /version.json without a body and refuses other methods', async () => {
    const { env, ctx } = setup()
    stubRuntime(() => Response.json({ tag_name: 'v0.4.0', draft: false, prerelease: false }))
    const head = await worker.fetch(new Request('https://loop-now.app/version.json', { method: 'HEAD' }), env, ctx)
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    const post = await worker.fetch(new Request('https://loop-now.app/version.json', { method: 'POST', body: '{}' }), env, ctx)
    expect(post.status).toBe(405)
    expect(post.headers.get('Allow')).toBe('GET, HEAD')
  })
})
