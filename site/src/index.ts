// The Loop Now website Worker (loop-now-site, wrangler.jsonc): the VitePress build of docs/ as static assets, with the
// relay's pages for people (My computers, opening a computer) on the same origin.
//
// Cloudflare serves a request that matches a file of the build without running this code. Two kinds of request reach
// it: the relay's paths, which assets.run_worker_first in wrangler.jsonc lists (exactly relayPatterns below; a test
// checks that), and addresses with no file, which get the site's 404 page from the assets binding.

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
 * opens one computer, the JSON calls those pages make, and the relay's health check.
 */
export const relayPatterns = ['/computers', '/computers/*', '/open/*', '/api/*', '/healthz'] as const

/** Whether a request path belongs to the relay: a pattern ending in "/*" matches everything below its folder. */
export function isRelayPath(pathname: string): boolean {
  return relayPatterns.some((pattern) =>
    pattern.endsWith('/*') ? pathname.startsWith(pattern.slice(0, -1)) : pathname === pattern
  )
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!isRelayPath(new URL(request.url).pathname)) return env.ASSETS.fetch(request)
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
