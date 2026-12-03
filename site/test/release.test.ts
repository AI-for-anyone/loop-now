import { describe, expect, it, vi } from 'vitest'
import {
  type CacheLike,
  chooseRelease,
  freshFor,
  type GitHubRelease,
  ReleaseLookup,
  releaseTagAt,
  retryAfter,
  userAgent
} from '../src/release'

const source = 'https://github.com/AI-for-anyone/loop-now/releases/latest'
const releasePage = (tag: string) => `https://github.com/AI-for-anyone/loop-now/releases/tag/${tag}`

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

// GitHub as a queue of answers to the latest-release address: a status with an optional Location, or an error the
// request throws. A published release is a redirect to its page.
type Answer = { status: number; location?: string } | Error
const redirectTo = (tag: string): Answer => ({ status: 302, location: releasePage(tag) })
function fakeGitHub(...answers: Answer[]) {
  const requests: Request[] = []
  const fetch = vi.fn(async (request: Request) => {
    requests.push(request)
    const answer = answers.length > 1 ? answers.shift()! : answers[0]
    if (answer === undefined) throw new Error('no answer left')
    if (answer instanceof Error) throw answer
    return new Response(null, { status: answer.status, headers: answer.location ? { Location: answer.location } : {} })
  })
  return { fetch, requests }
}

const start = Date.UTC(2026, 11, 3, 12)

// One test's world: a clock, the shared cache, GitHub, and the background work a request leaves (ctx.waitUntil).
function world(...answers: Answer[]) {
  let time = start
  const cache = fakeCache()
  const github = fakeGitHub(...answers)
  const pending: Promise<unknown>[] = []
  const waitUntil = (promise: Promise<unknown>) => {
    pending.push(promise)
  }
  const lookup = () => new ReleaseLookup({ source, fetch: github.fetch, cache, now: () => time, timeout: 50 })
  return {
    cache,
    github,
    lookup,
    waitUntil,
    // What a request learns from the lookup, and the tag alone.
    latest: (from: ReleaseLookup) => from.latest(waitUntil),
    tag: async (from: ReleaseLookup) => (await from.latest(waitUntil)).tag,
    advance: (ms: number) => {
      time += ms
    },
    // Lets the background work finish, as the runtime does after the response is sent.
    settle: async () => {
      while (pending.length > 0) await pending.shift()
    }
  }
}

describe('releaseTagAt', () => {
  it.each([
    ['the release page GitHub redirects to', releasePage('v0.4.0'), 'v0.4.0'],
    ['a two-digit version', releasePage('v12.0.31'), 'v12.0.31'],
    ['an address relative to the latest-release address', '/AI-for-anyone/loop-now/releases/tag/v0.4.0', 'v0.4.0'],
    // GitHub answers in the letters it was asked in; owner and repository names do not depend on them.
    ['other letter case in the owner and repository', 'https://github.com/ai-for-anyone/LOOP-NOW/releases/tag/v0.4.0', 'v0.4.0']
  ])('reads the tag from %s', (_, location, tag) => {
    expect(releaseTagAt(location, source)).toBe(tag)
  })

  it.each([
    ['the release list (a repository without a published release)', 'https://github.com/AI-for-anyone/loop-now/releases'],
    ['a pre-release tag', releasePage('v0.5.0-rc.1')],
    ['a tag that is not vX.Y.Z', releasePage('nightly')],
    ['a tag with markup', releasePage('v1.0.0%3Cscript%3E')],
    ['a path below the release page', `${releasePage('v0.4.0')}/assets`],
    ['another repository', 'https://github.com/someone/else/releases/tag/v9.0.0'],
    ['another host', 'https://example.com/AI-for-anyone/loop-now/releases/tag/v9.0.0'],
    ['the sign-in page', 'https://github.com/login?return_to=%2FAI-for-anyone%2Floop-now%2Freleases%2Flatest'],
    ['nothing', '']
  ])('never counts %s', (_, location) => {
    expect(releaseTagAt(location, source)).toBeNull()
  })
})

describe('chooseRelease', () => {
  const checked = (tag: string | null, lastError: string | null = null): GitHubRelease => ({
    tag,
    checkedAt: '2026-12-03T12:00:00.000Z',
    lastError
  })

  it('shows the release on GitHub when it is newer than the one of the build', () => {
    expect(chooseRelease(checked('v0.4.0'), 'v0.3.9')).toEqual({
      release: 'v0.4.0',
      source: 'github',
      checkedAt: '2026-12-03T12:00:00.000Z',
      lastError: null
    })
  })

  it('shows the release on GitHub when it is the one of the build', () => {
    expect(chooseRelease(checked('v0.4.0'), 'v0.4.0')).toMatchObject({ release: 'v0.4.0', source: 'github' })
  })

  it('shows the release of the build when the last good answer of GitHub is older (a site built after the release)', () => {
    expect(chooseRelease(checked('v0.3.9', 'GitHub answered 429'), 'v0.4.0')).toEqual({
      release: 'v0.4.0',
      source: 'build',
      checkedAt: '2026-12-03T12:00:00.000Z',
      lastError: 'GitHub answered 429'
    })
  })

  it.each([
    ['v0.10.0', 'v0.9.9', 'v0.10.0'],
    ['v0.9.9', 'v0.10.0', 'v0.10.0'],
    ['v1.0.0', 'v0.99.99', 'v1.0.0'],
    ['v0.4.10', 'v0.4.9', 'v0.4.10']
  ])('compares %s and %s as versions, not as text', (github, built, newer) => {
    expect(chooseRelease(checked(github), built).release).toBe(newer)
  })

  it('shows the release of the build while GitHub has never answered one', () => {
    expect(chooseRelease(checked(null, 'GitHub answered 503'), 'v0.3.9')).toMatchObject({
      release: 'v0.3.9',
      source: 'build',
      lastError: 'GitHub answered 503'
    })
  })

  it('shows the release on GitHub when the build has none', () => {
    expect(chooseRelease(checked('v0.4.0'), null)).toMatchObject({ release: 'v0.4.0', source: 'github' })
  })

  it('knows no release when neither has one (the pages show "Latest release" from the build)', () => {
    expect(chooseRelease(checked(null, 'GitHub answered 404'), null)).toMatchObject({ release: null, source: 'build' })
  })

  it('leaves the pages as built while the release of the build cannot be read, even with a release on GitHub', () => {
    expect(chooseRelease(checked('v0.3.9'), undefined)).toEqual({
      release: null,
      source: 'build',
      checkedAt: '2026-12-03T12:00:00.000Z',
      lastError: null
    })
  })
})

describe('ReleaseLookup', () => {
  it('reads the latest release from where GitHub redirects the latest-release address', async () => {
    const w = world(redirectTo('v0.4.0'))
    expect(await w.latest(w.lookup())).toEqual({ tag: 'v0.4.0', checkedAt: '2026-12-03T12:00:00.000Z', lastError: null })
    expect(w.github.fetch).toHaveBeenCalledTimes(1)
  })

  it('asks without a key, without following the redirect and without anything about the visitor, naming the site', async () => {
    const w = world(redirectTo('v0.4.0'))
    await w.latest(w.lookup())
    const sent = w.github.requests[0]!
    expect(sent.url).toBe(source)
    expect(sent.method).toBe('GET')
    expect(sent.redirect).toBe('manual')
    expect(sent.headers.get('User-Agent')).toBe(userAgent)
    expect(userAgent).toMatch(/loop-now\.app/)
    expect([...sent.headers.keys()]).toEqual(['user-agent'])
  })

  it('answers from memory while the tag is fresh, without asking GitHub again', async () => {
    const w = world(redirectTo('v0.4.0'))
    const lookup = w.lookup()
    await w.latest(lookup)
    w.advance(freshFor - 1)
    expect(await w.latest(lookup)).toEqual({ tag: 'v0.4.0', checkedAt: '2026-12-03T12:00:00.000Z', lastError: null })
    expect(w.github.fetch).toHaveBeenCalledTimes(1)
  })

  it('answers from the cache in another isolate, without asking GitHub again', async () => {
    const w = world(redirectTo('v0.4.0'))
    await w.latest(w.lookup())
    await w.settle()
    w.advance(freshFor - 1)
    expect(await w.latest(w.lookup())).toEqual({ tag: 'v0.4.0', checkedAt: '2026-12-03T12:00:00.000Z', lastError: null })
    expect(w.github.fetch).toHaveBeenCalledTimes(1)
  })

  it('keeps the cached tag for the long run, past its freshness, so it can stand in when GitHub fails', async () => {
    const w = world(redirectTo('v0.4.0'))
    await w.latest(w.lookup())
    await w.settle()
    const [entry] = [...w.cache.entries.values()]
    const maxAge = Number(/max-age=(\d+)/.exec(entry!.headers.get('Cache-Control') ?? '')?.[1])
    expect(maxAge * 1000).toBeGreaterThanOrEqual(7 * 24 * 3600 * 1000)
  })

  it('once the tag is stale, answers it at once and checks GitHub in the background', async () => {
    const w = world(redirectTo('v0.4.0'), redirectTo('v0.4.1'))
    const lookup = w.lookup()
    await w.latest(lookup)
    w.advance(freshFor)
    expect(await w.tag(lookup)).toBe('v0.4.0')
    await w.settle()
    expect(w.github.fetch).toHaveBeenCalledTimes(2)
    // The new tag, with the time of the check that found it, in memory and in the cache: a new isolate answers it
    // without asking.
    const checked = { tag: 'v0.4.1', checkedAt: '2026-12-03T12:10:00.000Z', lastError: null }
    expect(await w.latest(lookup)).toEqual(checked)
    expect(await w.latest(w.lookup())).toEqual(checked)
    expect(w.github.fetch).toHaveBeenCalledTimes(2)
  })

  it.each<[string, Answer, string]>([
    ['a server error', { status: 502 }, 'GitHub answered 502'],
    ['the rate limit', { status: 429 }, 'GitHub answered 429'],
    ['a refusal', { status: 403 }, 'GitHub answered 403'],
    ['no such repository', { status: 404 }, 'GitHub answered 404'],
    ['an answer that is not a redirect', { status: 200 }, 'GitHub answered 200'],
    // The address GitHub redirected to is not repeated: it may carry a query, and the error is public (/version.json).
    [
      'a redirect to the release list (no published release)',
      { status: 302, location: 'https://github.com/AI-for-anyone/loop-now/releases' },
      'GitHub redirected to a page that is not a vX.Y.Z release'
    ],
    ['a redirect to a pre-release tag', redirectTo('v0.5.0-rc.1'), 'GitHub redirected to a page that is not a vX.Y.Z release'],
    [
      'a redirect with a query',
      { status: 302, location: 'https://github.com/login?return_to=%2Freleases&state=s3cr3t' },
      'GitHub redirected to a page that is not a vX.Y.Z release'
    ],
    ['a redirect without an address', { status: 302 }, 'GitHub redirected without a Location'],
    ['a network error', new Error('connection reset'), 'connection reset']
  ])('keeps the last good tag on %s, says why, and asks again only after a pause', async (_, failure, why) => {
    const w = world(redirectTo('v0.4.0'), failure, redirectTo('v0.4.1'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const lookup = w.lookup()
    await w.latest(lookup)
    w.advance(freshFor)
    expect(await w.tag(lookup)).toBe('v0.4.0')
    await w.settle()
    expect(w.github.fetch).toHaveBeenCalledTimes(2)
    expect(error).toHaveBeenCalledWith(`latest release: ${why}; keeping v0.4.0`)
    error.mockRestore()
    // The failure is remembered in memory and in the cache: no isolate asks again during the pause, and both say why.
    const failed = { tag: 'v0.4.0', checkedAt: '2026-12-03T12:10:00.000Z', lastError: why }
    w.advance(retryAfter - 1)
    expect(await w.latest(lookup)).toEqual(failed)
    expect(await w.latest(w.lookup())).toEqual(failed)
    expect(w.github.fetch).toHaveBeenCalledTimes(2)
    // After the pause GitHub is asked again; a good answer clears the error.
    w.advance(1)
    expect(await w.tag(lookup)).toBe('v0.4.0')
    await w.settle()
    expect(w.github.fetch).toHaveBeenCalledTimes(3)
    expect(await w.latest(lookup)).toEqual({ tag: 'v0.4.1', checkedAt: '2026-12-03T12:12:00.000Z', lastError: null })
  })

  it('keeps the last good tag when GitHub does not answer in time, and says so', async () => {
    const w = world(redirectTo('v0.4.0'))
    const lookup = w.lookup()
    await w.latest(lookup)
    w.github.fetch.mockImplementationOnce(
      (request: Request) =>
        new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason)))
    )
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    w.advance(freshFor)
    expect(await w.tag(lookup)).toBe('v0.4.0')
    await w.settle()
    error.mockRestore()
    expect(await w.latest(lookup)).toEqual({
      tag: 'v0.4.0',
      checkedAt: '2026-12-03T12:10:00.000Z',
      lastError: 'GitHub did not answer within 50 ms'
    })
  })

  it('answers null when there never was a good tag, saying why (the page keeps the one it was built with)', async () => {
    const w = world({ status: 503 })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await w.latest(w.lookup())).toEqual({ tag: null, checkedAt: '2026-12-03T12:00:00.000Z', lastError: 'GitHub answered 503' })
    expect(error).toHaveBeenCalledWith('latest release: GitHub answered 503; keeping the built version')
    error.mockRestore()
    // And does not ask again for every visitor.
    await w.settle()
    expect(await w.tag(w.lookup())).toBeNull()
    expect(w.github.fetch).toHaveBeenCalledTimes(1)
  })

  it('asks GitHub once for visitors who come at the same time', async () => {
    const w = world(redirectTo('v0.4.0'))
    const lookup = w.lookup()
    const tags = await Promise.all([w.tag(lookup), w.tag(lookup), w.tag(lookup)])
    expect(tags).toEqual(['v0.4.0', 'v0.4.0', 'v0.4.0'])
    expect(w.github.fetch).toHaveBeenCalledTimes(1)
  })

  it('still answers when the cache fails', async () => {
    const w = world(redirectTo('v0.4.0'))
    w.cache.match = async () => {
      throw new Error('cache down')
    }
    w.cache.put = async () => {
      throw new Error('cache down')
    }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const lookup = w.lookup()
    expect(await w.tag(lookup)).toBe('v0.4.0')
    await w.settle()
    expect(await w.tag(lookup)).toBe('v0.4.0')
    error.mockRestore()
  })

  it('asks GitHub again instead of using a cache entry without the time and the error of the last check', async () => {
    const w = world(redirectTo('v0.4.0'), redirectTo('v0.4.1'))
    await w.latest(w.lookup())
    await w.settle()
    // The entry as the lookup that asked GitHub's API wrote it: a tag and the time of the next check only.
    const [key] = [...w.cache.entries.keys()]
    w.cache.entries.set(key!, { body: JSON.stringify({ tag: 'v0.3.9', checkAt: start + freshFor }), headers: new Headers() })
    expect(await w.latest(w.lookup())).toEqual({ tag: 'v0.4.1', checkedAt: '2026-12-03T12:00:00.000Z', lastError: null })
    expect(w.github.fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps lookups of different sources apart in the cache', async () => {
    const w = world(redirectTo('v0.4.0'))
    await w.latest(w.lookup())
    await w.settle()
    const other = new ReleaseLookup({
      source: 'http://127.0.0.1:9/x/y/releases/latest',
      fetch: async () => new Response(null, { status: 302, headers: { Location: '/x/y/releases/tag/v9.9.9' } }),
      cache: w.cache,
      now: () => start
    })
    expect(await w.tag(other)).toBe('v9.9.9')
  })
})
