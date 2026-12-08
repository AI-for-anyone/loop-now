import { afterEach, describe, expect, it, vi } from 'vitest'
import worker, { type Context, type Env, isDemoPagePath, isHomePath, isRangePath, isRelayPath, matches } from '../src/index'

// A binding that records what it was asked and answers with its own name; pages, by path, answer as given.
function fakeBinding(name: string, pages: Record<string, string> = {}) {
  const requests: Request[] = []
  return {
    requests,
    fetch: vi.fn(async (request: Request) => {
      requests.push(request)
      const page = pages[new URL(request.url).pathname]
      if (page !== undefined) return new Response(page, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      return new Response(`from ${name}`, { status: 200, headers: { 'X-From': name } })
    })
  }
}

// The built English home page with the version line HomePage.vue renders: the build's release, or "Latest release"
// when the build found none.
const builtHome = (release: string | null) =>
  `<!doctype html><html><body><p class="lnh-meta"><span data-release="">${release ?? 'Latest release'}</span> · macOS</p></body></html>`

// Each setup has its own release source, so the Worker's lookups (one per source, kept between requests) start empty.
let sources = 0

function setup(built: string | null = null) {
  const assets = fakeBinding('assets', { '/': builtHome(built) })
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

// GitHub's answer to a latest-release address (github.test/<n>/releases/latest): a redirect to the release's page.
const releasedAs = (tag: string) => (request: Request) =>
  new Response(null, { status: 302, headers: { Location: request.url.replace(/\/latest$/, `/tag/${tag}`) } })

// GitHub and the Cache API as the Worker finds them in the runtime: globals.
function stubRuntime(github: (request: Request) => Response | Promise<Response>) {
  const fetch = vi.fn(async (request: Request) => github(request))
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

describe('isDemoPagePath', () => {
  it('covers the demo console’s pages, not its files or its index', () => {
    expect(isDemoPagePath('/demo/p/notes-app/tasks')).toBe(true)
    expect(isDemoPagePath('/demo/settings')).toBe(true)
    expect(isDemoPagePath('/demo/')).toBe(false)
    expect(isDemoPagePath('/demo')).toBe(false)
    expect(isDemoPagePath('/demo/assets/index-abc.js')).toBe(false)
    expect(isDemoPagePath('/demo/favicon.svg')).toBe(false)
    expect(isDemoPagePath('/demonstration')).toBe(false)
    expect(isDemoPagePath('/guide/demo/x')).toBe(false)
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

  it('gives a page of the demo console that is no file the demo’s index page, with its headers', async () => {
    const { env, ctx } = setup()
    const asked: string[] = []
    env.ASSETS = {
      fetch: async (request: Request) => {
        const { pathname } = new URL(request.url)
        asked.push(`${request.method} ${pathname}${new URL(request.url).search}`)
        if (pathname === '/demo/') return new Response('<!doctype html><title>demo</title>', { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "connect-src 'self'" } })
        return new Response('not found', { status: 404 })
      }
    }
    const response = await worker.fetch(new Request('https://loop-now.app/demo/p/notes-app/tasks?lang=zh-CN'), env, ctx)
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('<title>demo</title>')
    expect(response.headers.get('Content-Security-Policy')).toBe("connect-src 'self'")
    expect(asked).toEqual(['GET /demo/p/notes-app/tasks?lang=zh-CN', 'GET /demo/'])
  })

  it('leaves a missing file of the demo console a 404', async () => {
    const { env, ctx } = setup()
    env.ASSETS = { fetch: async () => new Response('not found', { status: 404 }) }
    const response = await worker.fetch(new Request('https://loop-now.app/demo/assets/gone.js'), env, ctx)
    expect(response.status).toBe(404)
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
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    stubRuntime(() => new Response('down', { status: 503 }))
    const request = new Request(`https://loop-now.app${path}`, { headers: { 'If-None-Match': '"abc"' } })
    const response = await worker.fetch(request, env, ctx)
    error.mockRestore()
    expect(response).toBe(await assets.fetch.mock.results[assets.requests.indexOf(request)]!.value)
    expect(relay.fetch).not.toHaveBeenCalled()
  })

  it.each(['/', '/zh/'])('gives %s to the static assets unchanged when the release of the build is newer than the one on GitHub', async (path) => {
    const { assets, env, ctx } = setup('v0.4.0')
    stubRuntime(releasedAs('v0.3.9'))
    const request = new Request(`https://loop-now.app${path}`)
    const response = await worker.fetch(request, env, ctx)
    expect(assets.requests).toContain(request)
    expect(response).toBe(await assets.fetch.mock.results[assets.requests.indexOf(request)]!.value)
  })

  it('answers /version.json with the latest release on GitHub, when it was checked and no error', async () => {
    const { assets, relay, env, ctx } = setup('v0.3.9')
    const github = stubRuntime(releasedAs('v0.4.0'))
    const before = Date.now()
    const response = await worker.fetch(new Request('https://loop-now.app/version.json'), env, ctx)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toMatch(/^application\/json/)
    expect(response.headers.get('Cache-Control')).toMatch(/max-age=\d+/)
    const body = (await response.json()) as Record<string, unknown>
    expect(body).toEqual({ release: 'v0.4.0', source: 'github', checkedAt: expect.any(String), lastError: null })
    expect(Date.parse(body.checkedAt as string)).toBeGreaterThanOrEqual(before - 1000)
    expect(github.fetch.mock.calls[0]![0].url).toBe(env.LATEST_RELEASE_URL)
    // The build's release comes from the built home page; the page itself is not asked for.
    expect(assets.requests.map((request) => new URL(request.url).pathname)).toEqual(['/'])
    expect(relay.fetch).not.toHaveBeenCalled()
  })

  it('answers /version.json with the release of the build when the one on GitHub is older', async () => {
    const { env, ctx } = setup('v0.4.0')
    stubRuntime(releasedAs('v0.3.9'))
    const response = await worker.fetch(new Request('https://loop-now.app/version.json'), env, ctx)
    expect(await response.json()).toEqual({ release: 'v0.4.0', source: 'build', checkedAt: expect.any(String), lastError: null })
  })

  it('answers /version.json with the release of the build and the error while GitHub fails', async () => {
    const { env, ctx } = setup('v0.3.9')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    stubRuntime(() => new Response('slow down', { status: 429 }))
    const response = await worker.fetch(new Request('https://loop-now.app/version.json'), env, ctx)
    error.mockRestore()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      release: 'v0.3.9',
      source: 'build',
      checkedAt: expect.any(String),
      lastError: 'GitHub answered 429'
    })
  })

  it('answers /version.json with null while neither GitHub nor the build knows a release', async () => {
    const { env, ctx } = setup(null)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    stubRuntime(() => {
      throw new Error('offline')
    })
    const response = await worker.fetch(new Request('https://loop-now.app/version.json'), env, ctx)
    error.mockRestore()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ release: null, source: 'build', checkedAt: expect.any(String), lastError: 'offline' })
  })

  it('reads the built home page once, not for every request', async () => {
    const { assets, env, ctx } = setup('v0.3.9')
    stubRuntime(releasedAs('v0.4.0'))
    await worker.fetch(new Request('https://loop-now.app/version.json'), env, ctx)
    await worker.fetch(new Request('https://loop-now.app/version.json'), env, ctx)
    expect(assets.requests).toHaveLength(1)
  })

  // A read of the built home page that fails says nothing about the build: the pages stay as built (the release
  // GitHub gives may be older), and the next request reads the page again.
  it.each<[string, () => Response]>([
    ['answers 503', () => new Response('busy', { status: 503 })],
    [
      'fails',
      () => {
        throw new Error('assets unavailable')
      }
    ]
  ])('leaves the home pages as built while the built home page %s, and reads it again', async (_, failure) => {
    const { assets, env, ctx } = setup('v0.4.0')
    const answer = assets.fetch.getMockImplementation()!
    let failing = true
    assets.fetch.mockImplementation(async (request: Request) => {
      if (failing && new URL(request.url).pathname === '/' && request.headers.get('If-None-Match') === null) {
        assets.requests.push(request)
        return failure()
      }
      return answer(request)
    })
    stubRuntime(releasedAs('v0.3.9'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const version = async () => (await worker.fetch(new Request('https://loop-now.app/version.json'), env, ctx)).json()
    expect(await version()).toEqual({ release: null, source: 'build', checkedAt: expect.any(String), lastError: null })
    const home = new Request('https://loop-now.app/zh/')
    const response = await worker.fetch(home, env, ctx)
    expect(response).toBe(await assets.fetch.mock.results[assets.requests.indexOf(home)]!.value)
    expect(error).toHaveBeenCalled()
    error.mockRestore()
    // Once the page can be read, the build's release counts again: newer than GitHub's, so it is the one shown.
    failing = false
    expect(await version()).toEqual({ release: 'v0.4.0', source: 'build', checkedAt: expect.any(String), lastError: null })
    const reads = assets.requests.filter((request) => new URL(request.url).pathname === '/')
    expect(reads).toHaveLength(3)
  })

  it('answers HEAD /version.json without a body and refuses other methods', async () => {
    const { env, ctx } = setup()
    stubRuntime(releasedAs('v0.4.0'))
    const head = await worker.fetch(new Request('https://loop-now.app/version.json', { method: 'HEAD' }), env, ctx)
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    const post = await worker.fetch(new Request('https://loop-now.app/version.json', { method: 'POST', body: '{}' }), env, ctx)
    expect(post.status).toBe(405)
    expect(post.headers.get('Allow')).toBe('GET, HEAD')
  })
})
