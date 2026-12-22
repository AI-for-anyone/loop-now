import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReplyFolderContext } from '@/features/chat/local-images'
import type { PanelFile } from './types'
import { FILE_WATCH_INTERVAL_MS, FILE_WATCH_TIMEOUT_MS, useFileWatch } from './use-file-watch'

const stubFolder: ReplyFolderContext = {
  roots: [],
  maxBytes: 1024,
  contentURL: (p) => `/content/${p}`,
  rawURL: (p) => `/raw/${p}`,
}

function makeFile(path: string, maxBytes = 1024): PanelFile {
  return {
    path,
    name: path.split('/').pop() ?? path,
    contentURL: `/content/${path}`,
    rawURL: `/raw/${path}`,
    suffix: '',
    maxBytes,
    folder: stubFolder,
  }
}

function headResponse(status: number, headers: Record<string, string> = {}) {
  return new Response(null, { status, headers })
}

describe('useFileWatch', () => {
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    vi.useFakeTimers()
    fetchSpy.mockReset()
    vi.stubGlobal('fetch', fetchSpy)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('polls HEAD every 2s and bumps revision when ETag, Last-Modified or Content-Length changes', async () => {
    fetchSpy
      .mockResolvedValueOnce(headResponse(200, { etag: '"v1"', 'content-length': '100' }))
      .mockResolvedValueOnce(headResponse(200, { etag: '"v1"', 'content-length': '100' }))
      .mockResolvedValueOnce(headResponse(200, { etag: '"v2"', 'content-length': '100' }))

    const file = makeFile('plan.md')
    const { result } = renderHook(() => useFileWatch(file, true))

    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchSpy).toHaveBeenCalledWith('/raw/plan.md', expect.objectContaining({ method: 'HEAD', cache: 'no-store' }))
    expect(result.current.status).toBe('ok')
    const rev1 = result.current.revision

    await act(async () => {
      vi.advanceTimersByTime(FILE_WATCH_INTERVAL_MS)
      await Promise.resolve()
    })
    expect(result.current.revision).toBe(rev1)

    await act(async () => {
      vi.advanceTimersByTime(FILE_WATCH_INTERVAL_MS)
      await Promise.resolve()
    })
    expect(result.current.revision).not.toBe(rev1)
  })

  it('marks 404 as deleted without bumping revision, and recovers when the file returns', async () => {
    fetchSpy
      .mockResolvedValueOnce(headResponse(200, { etag: '"v1"', 'content-length': '100' }))
      .mockResolvedValueOnce(headResponse(404))
      .mockResolvedValueOnce(headResponse(200, { etag: '"v1"', 'content-length': '100' }))

    const file = makeFile('plan.md')
    const { result } = renderHook(() => useFileWatch(file, true))

    await act(async () => {
      await Promise.resolve()
    })
    const rev1 = result.current.revision

    await act(async () => {
      vi.advanceTimersByTime(FILE_WATCH_INTERVAL_MS)
      await Promise.resolve()
    })
    expect(result.current.status).toBe('deleted')
    expect(result.current.revision).toBe(rev1)

    await act(async () => {
      vi.advanceTimersByTime(FILE_WATCH_INTERVAL_MS)
      await Promise.resolve()
    })
    expect(result.current.status).toBe('ok')
    expect(result.current.revision).not.toBe(rev1)
  })

  it('marks 413 or oversized non-media files as too-large, but allows oversized video and audio', async () => {
    fetchSpy
      .mockResolvedValueOnce(headResponse(200, { etag: '"big"', 'content-length': '2048' }))
      .mockResolvedValueOnce(headResponse(413))
      .mockResolvedValueOnce(headResponse(200, { etag: '"vid"', 'content-length': '99999999' }))

    const md = makeFile('big.md', 1024)
    const { result: mdRes, unmount: unmountMd } = renderHook(() => useFileWatch(md, true))
    await act(async () => {
      await Promise.resolve()
    })
    expect(mdRes.current.status).toBe('too-large')
    unmountMd()

    const pdf = makeFile('big.pdf', 1024)
    const { result: pdfRes, unmount: unmountPdf } = renderHook(() => useFileWatch(pdf, true))
    await act(async () => {
      await Promise.resolve()
    })
    expect(pdfRes.current.status).toBe('too-large')
    unmountPdf()

    const video = makeFile('clip.mp4', 1024)
    const { result: vidRes } = renderHook(() => useFileWatch(video, true))
    await act(async () => {
      await Promise.resolve()
    })
    expect(vidRes.current.status).toBe('ok')
  })

  it('pauses HEAD requests while the page is hidden and resumes when visible', async () => {
    fetchSpy.mockResolvedValue(headResponse(200, { etag: '"v1"', 'content-length': '10' }))
    const file = makeFile('plan.md')
    renderHook(() => useFileWatch(file, true))

    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      vi.advanceTimersByTime(FILE_WATCH_INTERVAL_MS * 3)
      await Promise.resolve()
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('bumps revision immediately on manual reload', async () => {
    fetchSpy.mockResolvedValue(headResponse(200, { etag: '"v1"', 'content-length': '10' }))
    const file = makeFile('index.html')
    const { result } = renderHook(() => useFileWatch(file, true))

    await act(async () => {
      await Promise.resolve()
    })
    const rev1 = result.current.revision

    await act(async () => {
      result.current.reload()
      await Promise.resolve()
    })
    expect(result.current.revision).not.toBe(rev1)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('waits for a slow answer instead of asking again, and says the file is out of reach when none comes', async () => {
    const answers: Array<(res: Response) => void> = []
    fetchSpy.mockImplementation(
      (_url, init) =>
        new Promise<Response>((resolve, reject) => {
          answers.push(resolve)
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        }),
    )
    const file = makeFile('plan.md')
    const { result } = renderHook(() => useFileWatch(file, true))

    // Two intervals pass before the first answer; it still counts.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FILE_WATCH_INTERVAL_MS * 2 + 10)
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    await act(async () => {
      answers[0](headResponse(404))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current.status).toBe('deleted')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FILE_WATCH_INTERVAL_MS)
    })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FILE_WATCH_TIMEOUT_MS)
    })
    expect(result.current.status).toBe('unreachable')
  })

  it('reload on a deleted file asks again without loading, so the content that is shown stays', async () => {
    fetchSpy.mockResolvedValue(headResponse(404))
    const file = makeFile('index.html')
    const { result } = renderHook(() => useFileWatch(file, true))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current.status).toBe('deleted')
    const shown = result.current.revision

    await act(async () => {
      result.current.reload()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(result.current.revision).toBe(shown)

    fetchSpy.mockResolvedValue(headResponse(200, { etag: '"v2"', 'content-length': '10' }))
    await act(async () => {
      result.current.reload()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current.status).toBe('ok')
    expect(result.current.revision).not.toBe(shown)
  })
})
