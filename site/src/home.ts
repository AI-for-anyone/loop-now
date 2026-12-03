// The home pages (/ and /zh/) with the latest release written in. HomePage.vue (docs/.vitepress/theme/home) renders
// the version as <span data-release="">v0.3.9</span>, with the build's value; the Worker sets the element's text and
// its data-release attribute to the latest release. So the page is right before any script runs, and when the page's
// script starts it reads the attribute and renders the same text (else Vue would put the build's value back).
import type { Fetcher } from './index'

/** The element the version is in, and the attribute that carries it to the page's script. */
export const releaseAttribute = 'data-release'

/**
 * The release the build wrote into the pages: the text of the version element of the built English home page, or null
 * when the build found none (the element then says "Latest release"). Throws when the page cannot be read, which says
 * nothing about the build.
 */
export async function builtRelease(assets: Fetcher, origin: string): Promise<string | null> {
  const response = await assets.fetch(new Request(new URL('/', origin)))
  if (response.status !== 200) {
    await response.body?.cancel()
    throw new Error(`the built home page answered ${response.status}`)
  }
  const version = new RegExp(`\\s${releaseAttribute}="[^"]*"[^>]*>\\s*(v\\d+\\.\\d+\\.\\d+)\\s*<`).exec(await response.text())
  return version?.[1] ?? null
}

/** The home page request answers, with tag written in; the page as built when tag is null. */
export async function homeWithRelease(request: Request, assets: Fetcher, tag: string | null): Promise<Response> {
  if (tag === null) return assets.fetch(request)
  // The whole page, whatever the browser holds: the build's ETag says nothing about the version written into it.
  const asked = new Headers(request.headers)
  asked.delete('If-None-Match')
  asked.delete('If-Modified-Since')
  const response = await assets.fetch(new Request(request.url, { method: request.method, headers: asked }))
  if (response.status !== 200 || !response.headers.get('Content-Type')?.startsWith('text/html')) return response

  // The page's own headers (type, cache, the _headers rules), with an ETag of the build and the version together.
  const headers = new Headers(response.headers)
  headers.delete('Content-Length')
  headers.delete('Last-Modified')
  const built = (response.headers.get('ETag') ?? '').replace(/^W\//, '').replace(/^"|"$/g, '')
  const etag = `W/"${built ? `${built}-` : ''}${tag}"`
  headers.set('ETag', etag)
  if (sameEtag(request.headers.get('If-None-Match'), etag)) {
    await response.body?.cancel()
    return new Response(null, { status: 304, headers })
  }
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
  return new HTMLRewriter()
    .on(`[${releaseAttribute}]`, {
      element(element) {
        element.setInnerContent(tag)
        element.setAttribute(releaseAttribute, tag)
      }
    })
    .transform(new Response(response.body, { status: 200, headers }))
}

// Whether an If-None-Match header names etag (the weak comparison of RFC 9110, which is what a GET uses).
function sameEtag(header: string | null, etag: string): boolean {
  if (header === null) return false
  const opaque = (tag: string) => tag.trim().replace(/^W\//, '')
  return header.split(',').some((tag) => tag.trim() === '*' || opaque(tag) === opaque(etag))
}
