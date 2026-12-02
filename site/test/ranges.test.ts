import { describe, expect, it } from 'vitest'
import { parseRange, withRanges } from '../src/ranges'
import type { Fetcher } from '../src/index'

const file = new TextEncoder().encode('0123456789')

// Static assets as Cloudflare serves them: the whole file with status 200 whatever the Range header says, no
// Content-Length, the _headers rules applied.
function fakeAssets(init: { status?: number; headers?: Record<string, string>; chunks?: Uint8Array[] } = {}) {
  const requests: Request[] = []
  const assets: Fetcher = {
    async fetch(request) {
      requests.push(request)
      const chunks = init.chunks ?? [file]
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk)
          controller.close()
        }
      })
      return new Response(init.status === 304 || request.method === 'HEAD' ? null : body, {
        status: init.status ?? 200,
        headers: init.headers ?? {
          'Content-Type': 'video/mp4',
          ETag: '"v1"',
          'Cache-Control': 'public, max-age=0, must-revalidate',
          'Content-Security-Policy': "default-src 'self'"
        }
      })
    }
  }
  return { assets, requests }
}

function get(headers: Record<string, string> = {}, method = 'GET') {
  return new Request('https://loop-now.app/home/intro-en.mp4', { method, headers })
}

describe('parseRange', () => {
  it.each([
    ['bytes=0-1', { start: 0, end: 1 }],
    ['bytes=0-', { start: 0, end: 9 }],
    ['bytes=5-', { start: 5, end: 9 }],
    ['bytes=8-100', { start: 8, end: 9 }],
    ['bytes=-3', { start: 7, end: 9 }],
    ['bytes=-30', { start: 0, end: 9 }],
    [' bytes=2-4 ', { start: 2, end: 4 }]
  ])('%s of 10 bytes', (header, want) => {
    expect(parseRange(header, 10)).toEqual(want)
  })

  it.each(['bytes=10-', 'bytes=10-12', 'bytes=-0'])('%s of 10 bytes cannot be served', (header) => {
    expect(parseRange(header, 10)).toBe('unsatisfiable')
  })

  it.each(['bytes=0-1,4-5', 'items=0-1', 'bytes=5-2', 'bytes=-', 'bytes=a-b', ''])(
    '%s is not a range we answer, so the whole file is the answer',
    (header) => {
      expect(parseRange(header, 10)).toBeNull()
    }
  )

  it('cannot serve any range of an empty file', () => {
    expect(parseRange('bytes=0-', 0)).toBe('unsatisfiable')
    expect(parseRange('bytes=-5', 0)).toBe('unsatisfiable')
  })
})

describe('withRanges', () => {
  it('passes the whole file through without a Range header, saying ranges are accepted', async () => {
    const { assets, requests } = fakeAssets()
    const response = await withRanges(get(), assets)
    expect(response.status).toBe(200)
    expect(response.headers.get('Accept-Ranges')).toBe('bytes')
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'self'")
    expect(response.headers.get('ETag')).toBe('"v1"')
    expect(await response.text()).toBe('0123456789')
    expect(requests).toHaveLength(1)
  })

  it('answers a range with 206 and only those bytes, keeping the file headers', async () => {
    const { assets, requests } = fakeAssets()
    const response = await withRanges(get({ Range: 'bytes=0-1' }), assets)
    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe('bytes 0-1/10')
    expect(response.headers.get('Content-Length')).toBe('2')
    expect(response.headers.get('Content-Type')).toBe('video/mp4')
    expect(response.headers.get('Accept-Ranges')).toBe('bytes')
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'self'")
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=0, must-revalidate')
    expect(await response.text()).toBe('01')
    // The assets are asked for the whole file: a Range header would make them drop their cache headers.
    expect(requests[0]!.headers.get('Range')).toBeNull()
  })

  it('cuts across the chunks the file arrives in', async () => {
    const enc = new TextEncoder()
    const { assets } = fakeAssets({
      chunks: [enc.encode('012'), enc.encode('3456'), enc.encode('789')],
      headers: { 'Content-Type': 'video/mp4' }
    })
    const response = await withRanges(get({ Range: 'bytes=2-7' }), assets)
    expect(response.headers.get('Content-Range')).toBe('bytes 2-7/10')
    expect(await response.text()).toBe('234567')
  })

  it('answers a suffix range with the last bytes', async () => {
    const { assets } = fakeAssets()
    const response = await withRanges(get({ Range: 'bytes=-3' }), assets)
    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe('bytes 7-9/10')
    expect(await response.text()).toBe('789')
  })

  it('answers 416 with the size for a range past the end', async () => {
    const { assets } = fakeAssets()
    const response = await withRanges(get({ Range: 'bytes=10-' }), assets)
    expect(response.status).toBe(416)
    expect(response.headers.get('Content-Range')).toBe('bytes */10')
    expect(await response.text()).toBe('')
  })

  it('sends the whole file for several ranges at once', async () => {
    const { assets } = fakeAssets()
    const response = await withRanges(get({ Range: 'bytes=0-1,4-5' }), assets)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('0123456789')
  })

  it('honours If-Range: the range only while the file is the one the browser has', async () => {
    const same = await withRanges(get({ Range: 'bytes=0-1', 'If-Range': '"v1"' }), fakeAssets().assets)
    expect(same.status).toBe(206)
    const changed = await withRanges(get({ Range: 'bytes=0-1', 'If-Range': '"v0"' }), fakeAssets().assets)
    expect(changed.status).toBe(200)
    expect(await changed.text()).toBe('0123456789')
  })

  it('answers HEAD with a range with the range headers and no body', async () => {
    const response = await withRanges(get({ Range: 'bytes=0-1' }, 'HEAD'), fakeAssets().assets)
    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe('bytes 0-1/10')
    expect(response.headers.get('Content-Length')).toBe('2')
    expect(response.body).toBeNull()
  })

  it('answers HEAD without a range as the assets do, saying ranges are accepted', async () => {
    const { assets, requests } = fakeAssets()
    const response = await withRanges(get({}, 'HEAD'), assets)
    expect(response.status).toBe(200)
    expect(response.headers.get('Accept-Ranges')).toBe('bytes')
    expect(response.body).toBeNull()
    expect(requests[0]!.method).toBe('HEAD')
  })

  it('passes other answers of the assets through: not modified, not found', async () => {
    const notModified = await withRanges(get({ 'If-None-Match': '"v1"', Range: 'bytes=0-1' }), fakeAssets({ status: 304 }).assets)
    expect(notModified.status).toBe(304)
    const missing = await withRanges(get({ Range: 'bytes=0-1' }), fakeAssets({ status: 404 }).assets)
    expect(missing.status).toBe(404)
  })

  it('leaves an encoded (compressed) answer whole', async () => {
    const { assets } = fakeAssets({ headers: { 'Content-Type': 'video/mp4', 'Content-Encoding': 'gzip' } })
    const response = await withRanges(get({ Range: 'bytes=0-1' }), assets)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Range')).toBeNull()
  })
})
