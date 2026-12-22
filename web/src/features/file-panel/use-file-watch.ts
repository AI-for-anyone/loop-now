import { useCallback, useEffect, useRef, useState } from 'react'
import { viewerKind, type PanelFile } from './types'

export const FILE_WATCH_INTERVAL_MS = 2000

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

// Polls HEAD on the active file's rawURL every 2s while the panel is open and the page is visible. Bumps revision when ETag,
// Last-Modified or Content-Length changes, or when the person presses reload. Video and audio have no size limit on the server.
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
  const fingerprintRef = useRef<string | null>(null)
  const lastStatusRef = useRef<FileWatchStatus>('ok')
  const checkRef = useRef<(() => void) | null>(null)

  const currentStatus: FileWatchStatus = state.url === rawURL ? state.status : 'ok'
  const currentSeq = state.url === rawURL ? state.seq : 1

  useEffect(() => {
    fingerprintRef.current = null
    lastStatusRef.current = 'ok'
    if (!rawURL || !enabled) {
      checkRef.current = null
      return
    }

    let cancelled = false
    let inFlight: AbortController | null = null
    let timer: ReturnType<typeof setInterval> | null = null

    const runHead = async () => {
      if (cancelled || document.visibilityState === 'hidden') return
      inFlight?.abort()
      const controller = new AbortController()
      inFlight = controller

      try {
        const res = await fetch(rawURL, {
          method: 'HEAD',
          cache: 'no-store',
          signal: controller.signal,
        })
        if (cancelled) return

        if (res.status === 404 || res.status === 410) {
          lastStatusRef.current = 'deleted'
          setState((prev) => ({
            url: rawURL,
            status: 'deleted',
            seq: prev.url === rawURL ? prev.seq : 1,
          }))
          return
        }

        if (res.status === 413) {
          lastStatusRef.current = 'too-large'
          setState((prev) => ({
            url: rawURL,
            status: 'too-large',
            seq: prev.url === rawURL ? prev.seq : 1,
          }))
          return
        }

        if (!res.ok) {
          lastStatusRef.current = 'unreachable'
          setState((prev) => ({
            url: rawURL,
            status: 'unreachable',
            seq: prev.url === rawURL ? prev.seq : 1,
          }))
          return
        }

        if (checkSizeLimit) {
          const lengthHeader = res.headers.get('content-length')
          const bytes = lengthHeader ? Number(lengthHeader) : Number.NaN
          if (Number.isFinite(bytes) && bytes > maxBytes) {
            lastStatusRef.current = 'too-large'
            setState((prev) => ({
              url: rawURL,
              status: 'too-large',
              seq: prev.url === rawURL ? prev.seq : 1,
            }))
            return
          }
        }

        const nextFp = headerFingerprint(res.headers)
        const prevFp = fingerprintRef.current
        const prevStatus = lastStatusRef.current
        fingerprintRef.current = nextFp
        lastStatusRef.current = 'ok'

        const changed = (prevFp !== null && nextFp !== prevFp) || prevStatus !== 'ok'
        setState((prev) => {
          const baseSeq = prev.url === rawURL ? prev.seq : 1
          return {
            url: rawURL,
            status: 'ok',
            seq: changed ? baseSeq + 1 : baseSeq,
          }
        })
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) return
        lastStatusRef.current = 'unreachable'
        setState((prev) => ({
          url: rawURL,
          status: 'unreachable',
          seq: prev.url === rawURL ? prev.seq : 1,
        }))
      }
    }

    const startTimer = () => {
      if (timer !== null) return
      timer = setInterval(() => {
        void runHead()
      }, FILE_WATCH_INTERVAL_MS)
    }

    const stopTimer = () => {
      if (timer === null) return
      clearInterval(timer)
      timer = null
    }

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stopTimer()
        inFlight?.abort()
      } else {
        void runHead()
        startTimer()
      }
    }

    checkRef.current = () => {
      void runHead()
    }

    if (document.visibilityState !== 'hidden') {
      void runHead()
      startTimer()
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      cancelled = true
      checkRef.current = null
      stopTimer()
      inFlight?.abort()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [rawURL, enabled, maxBytes, checkSizeLimit])

  const reload = useCallback(() => {
    if (!rawURL) return
    setState((prev) => ({
      url: rawURL,
      status: prev.url === rawURL ? prev.status : 'ok',
      seq: (prev.url === rawURL ? prev.seq : 1) + 1,
    }))
    checkRef.current?.()
  }, [rawURL])

  return {
    status: currentStatus,
    revision: `${rawURL ?? ''}:${currentSeq}`,
    reload,
  }
}
