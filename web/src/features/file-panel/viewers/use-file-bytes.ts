import { useEffect, useRef, useState } from 'react'

export interface FileBytes {
  // The newest content that could be read; null until there is one.
  bytes: ArrayBuffer | null
  // Whether the last try to read the file failed.
  failed: boolean
}

// The content of a raw file, loaded again for every new revision. The old content stays until the new one is there, also when the file
// cannot be read any more. One load at a time: a file that changes faster than it loads still shows versions of it, and the last one in
// the end. For one URL: a component that shows another file needs a key.
export function useFileBytes(url: string, revision: string): FileBytes {
  const [state, setState] = useState<FileBytes>({ bytes: null, failed: false })
  const load = useRef<(revision: string) => void>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    let wanted: string | undefined
    let running = false
    const run = async () => {
      running = true
      let loaded: string | undefined
      while (loaded !== wanted) {
        loaded = wanted
        const bytes = await read(url, controller.signal)
        if (controller.signal.aborted) return
        setState((last) => ({ bytes: bytes ?? last.bytes, failed: bytes === null }))
      }
      running = false
    }
    load.current = (next) => {
      wanted = next
      if (!running) void run()
    }
    return () => controller.abort()
  }, [url])

  useEffect(() => load.current?.(revision), [url, revision])

  return state
}

async function read(url: string, signal: AbortSignal): Promise<ArrayBuffer | null> {
  try {
    const response = await fetch(url, { signal, cache: 'no-cache' })
    return response.ok ? await response.arrayBuffer() : null
  } catch {
    return null
  }
}
