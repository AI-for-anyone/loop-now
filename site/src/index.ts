// The Loop Now website Worker (loop-now-site, wrangler.jsonc): the VitePress build of docs/ as static assets, with the
// relay's pages for people (My computers, opening a computer) on the same origin.
//
// Cloudflare serves a request that matches a file of the build without running this code. Two kinds of request reach
// it: the paths in assets.run_worker_first in wrangler.jsonc (exactly workerFirstPatterns below; a test checks that),
// which are the relay's paths, their redirects and the videos, and addresses with no file, which get the site's 404 page
// from the assets binding.
import { withRanges } from './ranges'

/** What the Worker uses of a binding: the assets binding and the relay's service binding both answer fetch. */
export interface Fetcher {
  fetch(request: Request): Promise<Response>
}

export interface Env {
  /** The VitePress build (docs/.vitepress/dist), with html_handling and not_found_handling from wrangler.jsonc. */
  ASSETS: Fetcher
  /** The relay Worker (loop-now-relay, in the loop-now-backend repository). */
  RELAY: Fetcher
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

/** assets.run_worker_first in wrangler.jsonc. */
export const workerFirstPatterns = [...relayPatterns, ...Object.keys(redirects), ...rangePatterns]

/** Whether a path matches a pattern the way Cloudflare matches run_worker_first: "*" is any run of characters. */
export function matches(pattern: string, pathname: string): boolean {
  const parts = pattern.split('*').map((part) => part.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&'))
  return new RegExp(`^${parts.join('.*')}$`).test(pathname)
}

export const isRelayPath = (pathname: string) => relayPatterns.some((pattern) => matches(pattern, pathname))
export const isRangePath = (pathname: string) => rangePatterns.some((pattern) => matches(pattern, pathname))

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const { pathname } = url
    const moved = Object.hasOwn(redirects, pathname) ? redirects[pathname] : undefined
    if (moved !== undefined) {
      url.pathname = moved
      return Response.redirect(url.toString(), 308)
    }
    if (isRangePath(pathname)) return withRanges(request, env.ASSETS)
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
