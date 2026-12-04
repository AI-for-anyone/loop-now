// Byte ranges for the site's videos. Cloudflare's static assets answer a Range request with the whole file and status
// 200, and Safari (on iPhones too) then does not play the video. For the paths in rangePatterns (src/index.ts) the
// Worker runs first, asks the assets for the whole file and answers the range itself.
import type { Fetcher } from './index'

/**
 * The first and last byte (inclusive) of the single range a Range header asks for in a file of size bytes;
 * "unsatisfiable" when it starts past the end; null when the header asks for nothing this answers (several ranges,
 * other units, a malformed range), in which case the whole file is the answer, as HTTP allows.
 */
export function parseRange(header: string, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return null
  const [, first = '', last = ''] = match
  if (first === '') {
    if (last === '') return null
    // A suffix: the last n bytes.
    const n = Number(last)
    if (n === 0 || size === 0) return 'unsatisfiable'
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(first)
  if (last !== '' && Number(last) < start) return null
  if (start >= size) return 'unsatisfiable'
  return { start, end: last === '' ? size - 1 : Math.min(Number(last), size - 1) }
}

/**
 * The assets' answer for request, with byte ranges: 206 and the bytes asked for, 416 past the end, the whole file
 * otherwise; Accept-Ranges says ranges work. The file's own headers (type, ETag, cache, the _headers rules) stay.
 */
export async function withRanges(request: Request, assets: Fetcher): Promise<Response> {
  const range = request.headers.get('Range')
  const ifRange = request.headers.get('If-Range')
  const head = request.method === 'HEAD'
  // Asked with a Range header the assets would leave out their cache headers; the whole file is what they send anyway.
  // A HEAD with a range needs the file to know its length.
  const headers = new Headers(request.headers)
  headers.delete('Range')
  headers.delete('If-Range')
  const response = await assets.fetch(new Request(request.url, { method: head && range !== null ? 'GET' : request.method, headers }))
  const encoded = (response.headers.get('Content-Encoding') ?? 'identity') !== 'identity'
  if (response.status !== 200 || encoded) return head ? withoutBody(response) : response

  const out = new Headers(response.headers)
  out.set('Accept-Ranges', 'bytes')
  const etag = response.headers.get('ETag')
  const wanted = range !== null && (request.method === 'GET' || head) && (ifRange === null || ifRange === etag)
  if (!wanted) return head ? withoutBody(response, out) : new Response(response.body, { status: 200, headers: out })

  // The assets do not say how long the file is, so read it (the videos are a few megabytes) and cut the range out.
  const file = await response.arrayBuffer()
  const bytes = parseRange(range, file.byteLength)
  if (bytes === null) return new Response(head ? null : file, { status: 200, headers: out })
  if (bytes === 'unsatisfiable') {
    out.delete('Content-Length')
    out.set('Content-Range', `bytes */${file.byteLength}`)
    return new Response(null, { status: 416, headers: out })
  }
  out.set('Content-Range', `bytes ${bytes.start}-${bytes.end}/${file.byteLength}`)
  out.set('Content-Length', String(bytes.end - bytes.start + 1))
  return new Response(head ? null : new Uint8Array(file, bytes.start, bytes.end - bytes.start + 1), { status: 206, headers: out })
}

// The answer to a HEAD request: the status and headers of response, its body (if any) left unread.
function withoutBody(response: Response, headers: Headers = response.headers): Response {
  response.body?.cancel().catch(() => {})
  return new Response(null, { status: response.status, statusText: response.statusText, headers })
}
