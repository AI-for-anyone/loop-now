import { useCallback, useEffect, useRef, useState } from 'react'
import { viewerKind, type PanelFile } from './types'

export const FILE_WATCH_INTERVAL_MS = 2000
// A request that takes longer counts as no answer. Until then the next one waits, so a slow connection still gets its answers.
export const FILE_WATCH_TIMEOUT_MS = 15_000

export type FileWatchStatus = 'ok' | 'deleted' | 'too-large' | 'unreachable'

export interface FileWatchState {
  status: FileWatchStatus
  revision: string
  reload: () => void
}

function headerFingerprint(headers: Headers): string {
  return [
    headers.get('etag') ?? '',
    headers.get('last-modified') ?? '',
    headers.get('content-length') ?? '',
  ].join('|')
}

// Asks for the active file's headers (HEAD on rawURL) every 2 s while the panel is open and the page is visible. Bumps revision when ETag,
// Last-Modified or Content-Length changes, when the file is back, or when the person presses reload. Video and audio have no size limit
// on the server.
export function useFileWatch(file: PanelFile | null, enabled: boolean): FileWatchState {
  const rawURL = file?.rawURL ?? null
  const maxBytes = file?.maxBytes ?? 0
  const kind = file ? viewerKind(file.path) : null
  const checkSizeLimit = kind !== 'video' && kind !== 'audio' && maxBytes > 0

  const [state, setState] = useState<{ url: string | null; status: FileWatchStatus; seq: number }>({
    url: rawURL,
    status: 'ok',
    seq: 1,
  })
  const checkRef = useRef<(() => void) | null>(null)

  const status: FileWatchStatus = state.url === rawURL ? state.status : 'ok'
  const seq = state.url === rawURL ? state.seq : 1

  useEffect(() => {
    if (!rawURL || !enabled) return

    let fingerprint: string | null = null
    let lastStatus: FileWatchStatus = 'ok'
    let inFlight: AbortController | null = null
    let timer: ReturnType<typeof setInterval> | null = null

    const settle = (next: FileWatchStatus, changed = false) => {
      lastStatus = next
      setState((prev) => {
        const base = prev.url === rawURL ? prev.seq : 1
        return { url: rawURL, status: next, seq: changed ? base + 1 : base }
      })
    }

    const statusOf = (res: Response): FileWatchStatus => {
      if (res.status === 404 || res.status === 410) return 'deleted'
      if (res.status === 413) return 'too-large'
      if (!res.ok) return 'unreachable'
      const bytes = Number(res.headers.get('content-length') ?? Number.NaN)
      return checkSizeLimit && bytes > maxBytes ? 'too-large' : 'ok'
    }

    const check = async () => {
      const controller = new AbortController()
      inFlight = controller
      let timedOut = false
      const timeout = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, FILE_WATCH_TIMEOUT_MS)
      try {
        const res = await fetch(rawURL, { method: 'HEAD', cache: 'no-store', signal: controller.signal })
        if (controller.signal.aborted) return
        const next = statusOf(res)
        if (next !== 'ok') {
          settle(next)
          return
        }
        const seen = headerFingerprint(res.headers)
        const changed = lastStatus !== 'ok' || (fingerprint !== null && seen !== fingerprint)
        fingerprint = seen
        settle('ok', changed)
      } catch {
        if (!controller.signal.aborted || timedOut) settle('unreachable')
      } finally {
        clearTimeout(timeout)
        if (inFlight === controller) inFlight = null
      }
    }

    const start = () => {
      void check()
      timer = setInterval(() => {
        if (!inFlight) void check()
      }, FILE_WATCH_INTERVAL_MS)
    }

    const stop = () => {
      if (timer !== null) clearInterval(timer)
      timer = null
      inFlight?.abort()
      inFlight = null
    }

    const onVisibility = () => {
      stop()
      if (document.visibilityState !== 'hidden') start()
    }

    checkRef.current = () => {
      inFlight?.abort()
      void check()
    }
    onVisibility()
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      checkRef.current = null
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [rawURL, enabled, maxBytes, checkSizeLimit])

  // Loads the file again. A file that is gone or out of reach is only asked for again: the content that is shown stays until it is back.
  const reload = useCallback(() => {
    if (!rawURL) return
    if (status === 'ok') setState((prev) => ({ url: rawURL, status: 'ok', seq: (prev.url === rawURL ? prev.seq : 1) + 1 }))
    checkRef.current?.()
  }, [rawURL, status])

  return { status, revision: `${rawURL ?? ''}:${seq}`, reload }
}
