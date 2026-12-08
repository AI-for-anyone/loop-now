// The Loop Now website Worker (loop-now-site, wrangler.jsonc): the VitePress build of docs/ as static assets, with the
// relay's pages for people (My computers, opening a computer) on the same origin, and the latest release of Loop Now
// on the home pages (src/home.ts, src/release.ts).
//
// Cloudflare serves a request that matches a file of the build without running this code. Two kinds of request reach
// it: the paths in assets.run_worker_first in wrangler.jsonc (exactly workerFirstPatterns below; a test checks that),
// which are the relay's paths, their redirects, the videos, the two home pages, /version.json and the demo console's
// pages; every other address with no file gets the site's 404 page from the assets.
import { builtRelease, homeWithRelease } from './home'
import { withRanges } from './ranges'
import { chooseRelease, ReleaseLookup, type SiteRelease } from './release'

// The Workers runtime reads every export of this module as an entry point, which must be a function or an object (a
// plain string stops the Worker from starting), so the path lists below are arrays.

/** What the Worker uses of a binding: the assets binding and the relay's service binding both answer fetch. */
export interface Fetcher {
  fetch(request: Request): Promise<Response>
}

export interface Env {
  /** The VitePress build (docs/.vitepress/dist), with html_handling and not_found_handling from wrangler.jsonc. */
  ASSETS: Fetcher
  /** The relay Worker (loop-now-relay, in the loop-now-backend repository). */
  RELAY: Fetcher
  /** GitHub's latest-release address for the Loop Now repository (vars in wrangler.jsonc; a local run may point elsewhere). */
  LATEST_RELEASE_URL: string
}

/** What the Worker uses of the request's execution context. */
export interface Context {
  /** Keeps the request alive for background work (a check of GitHub, a cache write) after the response. */
  waitUntil(promise: Promise<unknown>): void
}

/**
 * The relay's paths on loop-now.app, in the syntax of assets.run_worker_first: the "My computers" page, the page that
 * opens one computer, the JSON calls those pages make, and the relay's health check (the relay's own list:
 * loop-now-backend docs/api.md, "What the website forwards to the relay"). Every method; the request goes unchanged,
 * query included (Clerk may add one on the way back from a sign-in).
 */
export const relayPatterns = ['/computers', '/open/*', '/api/*', '/healthz'] as const

/** Addresses moved for good (308, query kept): the relay answers /computers exactly, and /computers/ with its 404. */
export const redirects: Readonly<Record<string, string>> = { '/computers/': '/computers' }

/** The intro videos, whose byte ranges the Worker answers (src/ranges.ts). */
export const rangePatterns = ['/home/*.mp4'] as const

/** The home pages, which get the latest release written in (src/home.ts). */
export const homePaths = ['/', '/zh/'] as const

/**
 * The release the home pages show, as JSON, for a home page the browser opens from another page of the site (the
 * site's own router renders it then, from the build, without asking the Worker), and for checking the site:
 * {"release": "v0.4.0" or null, "source": "github" or "build", "checkedAt": the last check of GitHub, "lastError": why
 * that check failed, or null} (SiteRelease in src/release.ts).
 */
export const versionPaths = ['/version.json'] as const

/**
 * The demo console (the real console on sample data, built from web/ into /demo/ by the docs build): a single-page app,
 * so a page of it opened directly or reloaded (/demo/p/notes-app/tasks, which is no file) gets its index page. The
 * assets answer a path with no file themselves (the site's 404 page), so the demo's paths come to the Worker first,
 * except its build's folders and files, which never need it ("!" rules go straight to the assets). Addresses of files (a
 * dot in the last part) keep their 404.
 */
export const demoPatterns = ['/demo/*', '!/demo/assets/*', '!/demo/fonts/*', '!/demo/icons/*', '!/demo/favicon.svg', '!/demo/manifest.json']

const demoPrefix = '/demo/'

export function isDemoPagePath(pathname: string): boolean {
  if (!pathname.startsWith(demoPrefix) || pathname.length === demoPrefix.length) return false
  return !pathname.slice(pathname.lastIndexOf('/') + 1).includes('.')
}

// The page itself when it exists, otherwise the demo's index page with its own headers (the _headers rules, its policy).
async function demoPage(request: Request, assets: Fetcher): Promise<Response> {
  const response = await assets.fetch(request)
  if (response.status !== 404) return response
  const index = new URL(request.url)
  index.pathname = demoPrefix
  index.search = ''
  return assets.fetch(new Request(index.toString(), { method: request.method === 'HEAD' ? 'HEAD' : 'GET', headers: request.headers }))
}

/** assets.run_worker_first in wrangler.jsonc. */
export const workerFirstPatterns = [...relayPatterns, ...Object.keys(redirects), ...rangePatterns, ...homePaths, ...versionPaths, ...demoPatterns]

/** Whether a path matches a pattern the way Cloudflare matches run_worker_first: "*" is any run of characters. */
export function matches(pattern: string, pathname: string): boolean {
  const parts = pattern.split('*').map((part) => part.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&'))
  return new RegExp(`^${parts.join('.*')}$`).test(pathname)
}

export const isRelayPath = (pathname: string) => relayPatterns.some((pattern) => matches(pattern, pathname))
export const isRangePath = (pathname: string) => rangePatterns.some((pattern) => matches(pattern, pathname))
export const isHomePath = (pathname: string) => (homePaths as readonly string[]).includes(pathname)
export const isVersionPath = (pathname: string) => (versionPaths as readonly string[]).includes(pathname)

// One lookup per source for as long as the isolate lives, so its requests share what it learned (src/release.ts).
const lookups = new Map<string, ReleaseLookup>()
// The build's release, read once per assets binding: the assets do not change while an isolate lives. A read that
// failed is not kept: the next request reads the page again.
const builtReleases = new WeakMap<Fetcher, Promise<string | null | undefined>>()

// The build's release (null: the build has none); undefined when the built home page cannot be read just now.
function builtReleaseOf(env: Env, url: URL): Promise<string | null | undefined> {
  let built = builtReleases.get(env.ASSETS)
  if (!built) {
    built = builtRelease(env.ASSETS, url.origin).catch((err: unknown) => {
      builtReleases.delete(env.ASSETS)
      console.error('built release: home page read failed:', err instanceof Error ? err.message : String(err))
      return undefined
    })
    builtReleases.set(env.ASSETS, built)
  }
  return built
}

// The release to show: GitHub's latest, unless the build's is newer (src/release.ts).
async function siteRelease(env: Env, ctx: Context, url: URL): Promise<SiteRelease> {
  let lookup = lookups.get(env.LATEST_RELEASE_URL)
  if (!lookup) {
    lookup = new ReleaseLookup({ source: env.LATEST_RELEASE_URL, fetch: (request) => fetch(request), cache: caches.default })
    lookups.set(env.LATEST_RELEASE_URL, lookup)
  }
  const [github, built] = await Promise.all([lookup.latest((promise) => ctx.waitUntil(promise)), builtReleaseOf(env, url)])
  return chooseRelease(github, built)
}

function versionAnswer(request: Request, release: SiteRelease): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed\n', {
      status: 405,
      headers: { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' }
    })
  }
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(release), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=60',
      'X-Content-Type-Options': 'nosniff'
    }
  })
}

export default {
  async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    const url = new URL(request.url)
    const { pathname } = url
    const moved = Object.hasOwn(redirects, pathname) ? redirects[pathname] : undefined
    if (moved !== undefined) {
      url.pathname = moved
      return Response.redirect(url.toString(), 308)
    }
    if (isRangePath(pathname)) return withRanges(request, env.ASSETS)
    if (isHomePath(pathname)) {
      // The pages already show the build's release; GitHub's is written in unless the build's is newer.
      const { release, source } = await siteRelease(env, ctx, url)
      return homeWithRelease(request, env.ASSETS, source === 'github' ? release : null)
    }
    if (isVersionPath(pathname)) return versionAnswer(request, await siteRelease(env, ctx, url))
    if (isDemoPagePath(pathname)) return demoPage(request, env.ASSETS)
    if (!isRelayPath(pathname)) return env.ASSETS.fetch(request)
    // The request as it came (method, address, headers, body), and the relay's answer as it comes back.
    try {
      return await env.RELAY.fetch(request)
    } catch (err) {
      console.error('relay request failed:', err instanceof Error ? err.message : String(err))
      return new Response('The Loop Now relay did not answer. Try again in a moment.\n', {
        status: 502,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
      })
    }
  }
}
