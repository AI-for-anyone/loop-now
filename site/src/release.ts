// The version on the home pages: the tag of the latest published release of Loop Now, read from GitHub while the site
// runs, so a release shows on the site without building it again. The build's own value (docs/.vitepress/config.ts)
// stays in the pages; the newer of the two is shown (chooseRelease), so a stale answer never hides a newer build.
//
// GitHub is asked without a key at github.com's latest-release address (LATEST_RELEASE_URL in wrangler.jsonc), which
// redirects to the release's page, …/releases/tag/vX.Y.Z; the tag is read from that redirect, which is not followed.
// GitHub's "latest" is never a draft or a pre-release. Its REST API is not used: asked without a key it counts against
// a quota per address, which Cloudflare's shared addresses use up (it answered 403 from Cloudflare on 2026-12-03).
//
// GitHub is asked at most once per freshFor in each Cloudflare data center: the answer is kept in the isolate's memory
// and in the data center's cache (the Cache API), with the time of the next check. A stale tag is answered at once and
// checked again in the background. When a check fails, the last good tag stays, the failure is kept beside it (and
// shown by /version.json), and the next check waits retryAfter; a data center that never had a good answer has no tag.

/** How long a good answer is used before GitHub is asked again. */
export const freshFor = 10 * 60_000
/** How long after a failed check the next one waits. */
export const retryAfter = 2 * 60_000
/** How long the cache keeps the last good tag, as the stand-in for a long GitHub failure. */
const keepFor = 30 * 24 * 3600_000
/** How long a check may take; a stale tag is answered meanwhile, so only a data center's first visitor waits. */
const defaultTimeout = 3000
/** The longest error kept: errors are shown in public (/version.json), so they stay short and name no address. */
const maxErrorLength = 300

/** Names the site in the requests to GitHub, as GitHub asks; nothing about the visitor goes with them. */
export const userAgent = 'loop-now-site (+https://loop-now.app)'

const isReleaseTag = (tag: unknown): tag is string => typeof tag === 'string' && /^v\d+\.\d+\.\d+$/.test(tag)

/**
 * The release tag in the address GitHub redirects a latest-release address (source, …/releases/latest) to:
 * …/releases/tag/vX.Y.Z of the same repository. Null for any other address: the release list (a repository with no
 * published release), a tag that is not vX.Y.Z, another repository or host.
 */
export function releaseTagAt(location: string, source: string): string | null {
  if (location === '') return null
  let from: URL
  let to: URL
  try {
    from = new URL(source)
    to = new URL(location, from)
  } catch {
    return null
  }
  // Owner and repository names do not depend on letter case, and GitHub answers in the case it was asked in.
  const prefix = `${from.pathname.replace(/\/latest$/, '')}/tag/`.toLowerCase()
  if (to.origin !== from.origin || !to.pathname.toLowerCase().startsWith(prefix)) return null
  const tag = to.pathname.slice(prefix.length)
  return isReleaseTag(tag) ? tag : null
}

/** What the lookup knows of GitHub's latest release. */
export interface GitHubRelease {
  /** The last good tag GitHub gave; null when it never gave one. */
  tag: string | null
  /** When GitHub was last asked, whatever it answered (ISO 8601). */
  checkedAt: string
  /** Why that last check failed; null when it succeeded. */
  lastError: string | null
}

/** What /version.json answers: the release the home pages show, where it came from, and the last check of GitHub. */
export interface SiteRelease {
  /**
   * The release shown; null when the pages show what they were built with and it is not known which release that is:
   * the build found none (the pages say "Latest release"), or its release cannot be read just now.
   */
  release: string | null
  /** github: GitHub's latest release; build: the value the pages were built with, newer or the only one known. */
  source: 'github' | 'build'
  checkedAt: string
  lastError: string | null
}

const versionParts = (tag: string) => tag.slice(1).split('.').map(Number)

/** Whether release tag a is newer than b (vX.Y.Z compared as numbers). */
function newer(a: string, b: string): boolean {
  const [x, y] = [versionParts(a), versionParts(b)]
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!
  return false
}

/**
 * The release to show: GitHub's, unless the build's (built, from the built home page; null when the build found none)
 * is newer or the only one. While the build's cannot be read (built undefined), the pages stay as built: GitHub's
 * release may be older than the one they show.
 */
export function chooseRelease(github: GitHubRelease, built: string | null | undefined): SiteRelease {
  const { tag, checkedAt, lastError } = github
  const fromBuild = tag === null || built === undefined || (built !== null && newer(built, tag))
  return { release: fromBuild ? (built ?? null) : tag, source: fromBuild ? 'build' : 'github', checkedAt, lastError }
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

/** The last check of GitHub: the last good tag (null when there never was one), and when to ask again. */
interface Known {
  tag: string | null
  checkedAt: number
  lastError: string | null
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
   * What is known of the latest release; GitHub is asked first when nothing is. A check of GitHub that this request
   * starts but does not wait for goes to waitUntil, so the runtime lets it finish after the response.
   */
  async latest(waitUntil: (promise: Promise<unknown>) => void): Promise<GitHubRelease> {
    if (this.#due(this.#known)) {
      const cached = await this.#read()
      if (cached && (!this.#known || cached.checkAt > this.#known.checkAt)) this.#known = cached
    }
    const known = this.#known
    if (known && !this.#due(known)) return answer(known)
    this.#checking ??= this.#check(known, waitUntil).finally(() => {
      this.#checking = undefined
    })
    if (!known) return answer(await this.#checking)
    waitUntil(this.#checking)
    return answer(known)
  }

  #due(known: Known | undefined): boolean {
    return !known || this.#now() >= known.checkAt
  }

  // Asks GitHub; a good answer replaces the tag, anything else keeps the last good one and says why. Never throws.
  async #check(last: Known | undefined, waitUntil: (promise: Promise<unknown>) => void): Promise<Known> {
    const checkedAt = this.#now()
    let tag: string | null = null
    let failure: string | null = null
    try {
      const response = await this.#fetch(
        new Request(this.#source, {
          headers: { 'User-Agent': userAgent },
          redirect: 'manual',
          signal: AbortSignal.timeout(this.#timeout)
        })
      )
      await response.body?.cancel()
      const location = response.headers.get('Location')
      if (response.status < 300 || response.status > 399) failure = `GitHub answered ${response.status}`
      else if (location === null) failure = 'GitHub redirected without a Location'
      else {
        tag = releaseTagAt(location, this.#source)
        // Not the address itself: it may carry a query, and the error is shown in public (/version.json).
        if (tag === null) failure = 'GitHub redirected to a page that is not a vX.Y.Z release'
      }
    } catch (err) {
      failure =
        (err as { name?: unknown } | null)?.name === 'TimeoutError'
          ? `GitHub did not answer within ${this.#timeout} ms`
          : err instanceof Error
            ? err.message
            : String(err)
    }
    if (failure !== null) {
      failure = failure.slice(0, maxErrorLength)
      console.error(`latest release: ${failure}; keeping ${last?.tag ?? 'the built version'}`)
    }
    const known: Known = {
      tag: tag ?? last?.tag ?? null,
      checkedAt,
      lastError: failure,
      checkAt: checkedAt + (failure === null ? freshFor : retryAfter)
    }
    this.#known = known
    waitUntil(this.#write(known))
    return known
  }

  async #read(): Promise<Known | undefined> {
    try {
      const response = await this.#cache.match(this.#key)
      if (!response) return undefined
      const { tag, checkedAt, lastError, checkAt } = (await response.json()) as Partial<Known>
      if (typeof checkAt !== 'number' || typeof checkedAt !== 'number') return undefined
      if (!(tag === null || isReleaseTag(tag)) || !(lastError === null || typeof lastError === 'string')) return undefined
      return { tag, checkedAt, lastError, checkAt }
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

function answer({ tag, checkedAt, lastError }: Known): GitHubRelease {
  return { tag, checkedAt: new Date(checkedAt).toISOString(), lastError }
}
