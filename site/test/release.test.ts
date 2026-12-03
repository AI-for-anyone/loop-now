import { describe, expect, it, vi } from 'vitest'
import { type CacheLike, freshFor, ReleaseLookup, releaseTag, retryAfter, userAgent } from '../src/release'

const source = 'https://api.github.com/repos/AI-for-anyone/loop-now/releases/latest'

// GitHub's answer for a release (the fields the site reads, and a few it does not).
function release(tag: string, extra: Record<string, unknown> = {}) {
  return { tag_name: tag, name: tag, draft: false, prerelease: false, html_url: `https://github.com/x/${tag}`, ...extra }
}

// A Cache API stand-in shared by lookups, as the data center's cache is shared by the Worker's isolates.
function fakeCache() {
  const entries = new Map<string, { body: string; headers: Headers }>()
  const cache: CacheLike & { entries: typeof entries } = {
    entries,
    async match(key) {
      const entry = entries.get(key.url)
      return entry ? new Response(entry.body, { headers: entry.headers }) : undefined
    },
    async put(key, response) {
      entries.set(key.url, { body: await response.text(), headers: new Headers(response.headers) })
    }
  }
  return cache
}

// GitHub as a queue of answers: a status and JSON body, or an error the request throws.
type Answer = { status: number; body?: unknown } | Error
function fakeGitHub(...answers: Answer[]) {
  const requests: Request[] = []
  const fetch = vi.fn(async (request: Request) => {
    requests.push(request)
    const answer = answers.length > 1 ? answers.shift()! : answers[0]
    if (answer === undefined) throw new Error('no answer left')
    if (answer instanceof Error) throw answer
    return Response.json(answer.body ?? { message: 'error' }, { status: answer.status })
  })
  return { fetch, requests }
}

// One test's world: a clock, the shared cache, GitHub, and the background work a request leaves (ctx.waitUntil).
function world(...answers: Answer[]) {
  let time = Date.UTC(2026, 11, 3, 12)
  const cache = fakeCache()
  const github = fakeGitHub(...answers)
  const pending: Promise<unknown>[] = []
  const lookup = () => new ReleaseLookup({ source, fetch: github.fetch, cache, now: () => time, timeout: 50 })
  return {
    cache,
    github,
    lookup,
    advance: (ms: number) => {
      time += ms
    },
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise)
    },
    // Lets the background work finish, as the runtime does after the response is sent.
    settle: async () => {
      while (pending.length > 0) await pending.shift()
    }
  }
}

describe('releaseTag', () => {
  it('takes the tag of a published release', () => {
    expect(releaseTag(release('v0.4.0'))).toBe('v0.4.0')
    expect(releaseTag(release('v12.0.31'))).toBe('v12.0.31')
  })

  it.each([
    ['a pre-release', release('v0.5.0', { prerelease: true })],
    ['a draft', release('v0.5.0', { draft: true })],
    ['a pre-release tag', release('v0.5.0-rc.1')],
    ['a tag that is not vX.Y.Z', release('nightly')],
    ['a tag with markup', release('v1.0.0<script>')],
    ['no tag', { name: 'v0.4.0' }],
    ['not an object', 'v0.4.0'],
    ['nothing', null]
  ])('never counts %s', (_, body) => {
    expect(releaseTag(body)).toBeNull()
  })
})

describe('ReleaseLookup', () => {
  it('asks GitHub for the latest release and answers its tag', async () => {
    const w = world({ status: 200, body: release('v0.4.0') })
    expect(await w.lookup().tag(w.waitUntil)).toBe('v0.4.0')
    expect(w.github.fetch).toHaveBeenCalledTimes(1)
  })

  it('asks without a key and without anything about the visitor, naming the site', async () => {
    const w = world({ status: 200, body: release('v0.4.0') })
    await w.lookup().tag(w.waitUntil)
    const sent = w.github.requests[0]!
    expect(sent.url).toBe(source)
    expect(sent.method).toBe('GET')
    expect(sent.headers.get('User-Agent')).toBe(userAgent)
    expect(userAgent).toMatch(/loop-now\.app/)
    expect(sent.headers.get('Accept')).toBe('application/vnd.github+json')
    expect([...sent.headers.keys()].sort()).toEqual(['accept', 'user-agent', 'x-github-api-version'])
  })

  it('answers from memory while the tag is fresh, without asking GitHub again', async () => {
    const w = world({ status: 200, body: release('v0.4.0') })
    const lookup = w.lookup()
    await lookup.tag(w.waitUntil)
    w.advance(freshFor - 1)
    expect(await lookup.tag(w.waitUntil)).toBe('v0.4.0')
    expect(w.github.fetch).toHaveBeenCalledTimes(1)
  })

  it('answers from the cache in another isolate, without asking GitHub again', async () => {
    const w = world({ status: 200, body: release('v0.4.0') })
    await w.lookup().tag(w.waitUntil)
    await w.settle()
    w.advance(freshFor - 1)
    expect(await w.lookup().tag(w.waitUntil)).toBe('v0.4.0')
    expect(w.github.fetch).toHaveBeenCalledTimes(1)
  })

  it('keeps the cached tag for the long run, past its freshness, so it can stand in when GitHub fails', async () => {
    const w = world({ status: 200, body: release('v0.4.0') })
    await w.lookup().tag(w.waitUntil)
    await w.settle()
    const [entry] = [...w.cache.entries.values()]
    const maxAge = Number(/max-age=(\d+)/.exec(entry!.headers.get('Cache-Control') ?? '')?.[1])
    expect(maxAge * 1000).toBeGreaterThanOrEqual(7 * 24 * 3600 * 1000)
  })

  it('once the tag is stale, answers it at once and checks GitHub in the background', async () => {
    const w = world({ status: 200, body: release('v0.4.0') }, { status: 200, body: release('v0.4.1') })
    const lookup = w.lookup()
    await lookup.tag(w.waitUntil)
    w.advance(freshFor)
    expect(await lookup.tag(w.waitUntil)).toBe('v0.4.0')
    await w.settle()
    expect(w.github.fetch).toHaveBeenCalledTimes(2)
    expect(await lookup.tag(w.waitUntil)).toBe('v0.4.1')
    // The new tag reached the cache too: a new isolate answers it without asking.
    expect(await w.lookup().tag(w.waitUntil)).toBe('v0.4.1')
    expect(w.github.fetch).toHaveBeenCalledTimes(2)
  })

  it.each<[string, Answer]>([
    ['a server error', { status: 502, body: { message: 'Bad gateway' } }],
    ['the rate limit', { status: 403, body: { message: 'API rate limit exceeded' } }],
    ['no release', { status: 404, body: { message: 'Not Found' } }],
    ['an answer that is not a release', { status: 200, body: { message: 'hi' } }],
    ['a network error', new Error('connection reset')]
  ])('keeps the last good tag on %s, and asks again only after a pause', async (_, failure) => {
    const w = world({ status: 200, body: release('v0.4.0') }, failure)
    const lookup = w.lookup()
    await lookup.tag(w.waitUntil)
    w.advance(freshFor)
    expect(await lookup.tag(w.waitUntil)).toBe('v0.4.0')
    await w.settle()
    expect(w.github.fetch).toHaveBeenCalledTimes(2)
    // The failure is remembered in memory and in the cache: no isolate asks again during the pause.
    w.advance(retryAfter - 1)
    expect(await lookup.tag(w.waitUntil)).toBe('v0.4.0')
    expect(await w.lookup().tag(w.waitUntil)).toBe('v0.4.0')
    expect(w.github.fetch).toHaveBeenCalledTimes(2)
    w.advance(1)
    expect(await lookup.tag(w.waitUntil)).toBe('v0.4.0')
    await w.settle()
    expect(w.github.fetch).toHaveBeenCalledTimes(3)
  })

  it('keeps the last good tag when GitHub does not answer in time', async () => {
    const w = world({ status: 200, body: release('v0.4.0') })
    const lookup = w.lookup()
    await lookup.tag(w.waitUntil)
    w.github.fetch.mockImplementationOnce(
      (request: Request) =>
        new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason)))
    )
    w.advance(freshFor)
    expect(await lookup.tag(w.waitUntil)).toBe('v0.4.0')
    await w.settle()
    expect(await lookup.tag(w.waitUntil)).toBe('v0.4.0')
  })

  it('answers null when there never was a good tag (the page keeps the one it was built with)', async () => {
    const w = world({ status: 503 })
    expect(await w.lookup().tag(w.waitUntil)).toBeNull()
    // And does not ask again for every visitor.
    expect(await w.lookup().tag(w.waitUntil)).toBeNull()
    expect(w.github.fetch).toHaveBeenCalledTimes(1)
  })

  it('ignores a pre-release, keeping the last published release', async () => {
    const w = world({ status: 200, body: release('v0.4.0') }, { status: 200, body: release('v0.5.0-rc.1', { prerelease: true }) })
    const lookup = w.lookup()
    await lookup.tag(w.waitUntil)
    w.advance(freshFor)
    await lookup.tag(w.waitUntil)
    await w.settle()
    expect(w.github.fetch).toHaveBeenCalledTimes(2)
    expect(await lookup.tag(w.waitUntil)).toBe('v0.4.0')
  })

  it('ignores a pre-release when there is no published release yet', async () => {
    const w = world({ status: 200, body: release('v0.5.0', { prerelease: true }) })
    expect(await w.lookup().tag(w.waitUntil)).toBeNull()
  })

  it('asks GitHub once for visitors who come at the same time', async () => {
    const w = world({ status: 200, body: release('v0.4.0') })
    const lookup = w.lookup()
    const tags = await Promise.all([lookup.tag(w.waitUntil), lookup.tag(w.waitUntil), lookup.tag(w.waitUntil)])
    expect(tags).toEqual(['v0.4.0', 'v0.4.0', 'v0.4.0'])
    expect(w.github.fetch).toHaveBeenCalledTimes(1)
  })

  it('still answers when the cache fails', async () => {
    const w = world({ status: 200, body: release('v0.4.0') })
    w.cache.match = async () => {
      throw new Error('cache down')
    }
    w.cache.put = async () => {
      throw new Error('cache down')
    }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const lookup = w.lookup()
    expect(await lookup.tag(w.waitUntil)).toBe('v0.4.0')
    await w.settle()
    expect(await lookup.tag(w.waitUntil)).toBe('v0.4.0')
    error.mockRestore()
  })

  it('keeps lookups of different sources apart in the cache', async () => {
    const w = world({ status: 200, body: release('v0.4.0') })
    await w.lookup().tag(w.waitUntil)
    await w.settle()
    const other = new ReleaseLookup({
      source: 'http://127.0.0.1:9/releases/latest',
      fetch: async () => Response.json(release('v9.9.9')),
      cache: w.cache,
      now: () => Date.now()
    })
    expect(await other.tag(w.waitUntil)).toBe('v9.9.9')
  })
})
