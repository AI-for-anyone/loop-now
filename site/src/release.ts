// The version on the home pages: the tag of the latest published release of Loop Now, read from GitHub while the site
// runs, so a release shows on the site without building it again. The build's own value (docs/.vitepress/config.ts)
// stays in the pages and is what a page shows while no release is known.
//
// GitHub is asked at most once per freshFor in each Cloudflare data center: the answer is kept in the isolate's memory
// and in the data center's cache (the Cache API), with the time of the next check. A stale tag is answered at once and
// checked again in the background. When a check fails, the last good tag stays and the next check waits retryAfter; a
// data center that never had a good answer answers null.

/** How long a good answer is used before GitHub is asked again. */
export const freshFor = 10 * 60_000
/** How long after a failed check the next one waits. */
export const retryAfter = 2 * 60_000
/** How long the cache keeps the last good tag, as the stand-in for a long GitHub failure. */
const keepFor = 30 * 24 * 3600_000
/** How long a check may take; a stale tag is answered meanwhile, so only a data center's first visitor waits. */
const defaultTimeout = 3000

/** Names the site in the requests to GitHub, as GitHub asks; nothing about the visitor goes with them. */
export const userAgent = 'loop-now-site (+https://loop-now.app)'

const isReleaseTag = (tag: unknown): tag is string => typeof tag === 'string' && /^v\d+\.\d+\.\d+$/.test(tag)

/** The tag of a published release in GitHub's answer; null for a draft, a pre-release or anything not vX.Y.Z. */
export function releaseTag(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const { tag_name: tag, draft, prerelease } = body as Record<string, unknown>
  return draft === false && prerelease === false && isReleaseTag(tag) ? tag : null
}

/** The parts of the Cache API (caches.default) the lookup uses. */
export interface CacheLike {
  match(key: Request): Promise<Response | undefined>
  put(key: Request, response: Response): Promise<void>
}

export interface ReleaseLookupOptions {
  /** GitHub's latest-release address (LATEST_RELEASE_URL in wrangler.jsonc). */
  source: string
  fetch: (request: Request) => Promise<Response>
  cache: CacheLike
  now?: () => number
  /** Milliseconds a check may take. */
  timeout?: number
}

/** The last good tag (null when there never was one) and when to ask GitHub again. */
interface Known {
  tag: string | null
  checkAt: number
}

/** The latest release, for one source. One lookup lives as long as the isolate and is shared by its requests. */
export class ReleaseLookup {
  readonly #source: string
  readonly #fetch: (request: Request) => Promise<Response>
  readonly #cache: CacheLike
  readonly #now: () => number
  readonly #timeout: number
  // The cache entry, by an address of the site's own (the Cache API keeps entries per zone), one per source.
  readonly #key: Request
  #known: Known | undefined
  #checking: Promise<Known> | undefined

  constructor(options: ReleaseLookupOptions) {
    this.#source = options.source
    this.#fetch = options.fetch
    this.#cache = options.cache
    this.#now = options.now ?? Date.now
    this.#timeout = options.timeout ?? defaultTimeout
    this.#key = new Request(`https://loop-now.app/.cache/latest-release?source=${encodeURIComponent(this.#source)}`)
  }

  /**
   * The latest release's tag, or null when none is known. A check of GitHub that this request starts but does not wait
   * for goes to waitUntil, so the runtime lets it finish after the response.
   */
  async tag(waitUntil: (promise: Promise<unknown>) => void): Promise<string | null> {
    if (this.#due(this.#known)) {
      const cached = await this.#read()
      if (cached && (!this.#known || cached.checkAt > this.#known.checkAt)) this.#known = cached
    }
    const known = this.#known
    if (known && !this.#due(known)) return known.tag
    this.#checking ??= this.#check(known, waitUntil).finally(() => {
      this.#checking = undefined
    })
    if (!known) return (await this.#checking).tag
    waitUntil(this.#checking)
    return known.tag
  }

  #due(known: Known | undefined): boolean {
    return !known || this.#now() >= known.checkAt
  }

  // Asks GitHub; a good answer replaces the tag, anything else keeps the last good one. Never throws.
  async #check(last: Known | undefined, waitUntil: (promise: Promise<unknown>) => void): Promise<Known> {
    let tag: string | null = null
    let failure: string | undefined
    try {
      const response = await this.#fetch(
        new Request(this.#source, {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': userAgent, 'X-GitHub-Api-Version': '2022-11-28' },
          signal: AbortSignal.timeout(this.#timeout)
        })
      )
      if (!response.ok) {
        await response.body?.cancel()
        failure = `GitHub answered ${response.status}`
      } else {
        const body: unknown = await response.json()
        tag = releaseTag(body)
        // A pre-release or draft (GitHub's latest is neither) is not a failure: there is just nothing newer to show.
        const { draft, prerelease } = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
        if (tag === null && draft !== true && prerelease !== true) failure = 'GitHub answered no vX.Y.Z release'
      }
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err)
    }
    if (failure) console.error(`latest release: ${failure}; keeping ${last?.tag ?? 'the built version'}`)
    const known: Known = {
      tag: tag ?? last?.tag ?? null,
      checkAt: this.#now() + (failure ? retryAfter : freshFor)
    }
    this.#known = known
    waitUntil(this.#write(known))
    return known
  }

  async #read(): Promise<Known | undefined> {
    try {
      const response = await this.#cache.match(this.#key)
      if (!response) return undefined
      const { tag, checkAt } = (await response.json()) as Partial<Known>
      if (typeof checkAt !== 'number' || !(tag === null || isReleaseTag(tag))) return undefined
      return { tag, checkAt }
    } catch (err) {
      console.error('latest release: cache read failed:', err instanceof Error ? err.message : String(err))
      return undefined
    }
  }

  async #write(known: Known): Promise<void> {
    try {
      await this.#cache.put(
        this.#key,
        Response.json(known, { headers: { 'Cache-Control': `public, max-age=${Math.round(keepFor / 1000)}` } })
      )
    } catch (err) {
      console.error('latest release: cache write failed:', err instanceof Error ? err.message : String(err))
    }
  }
}
