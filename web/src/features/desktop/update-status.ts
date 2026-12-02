import { useEffect, useState } from 'react'
import type { DesktopUpdateInstallResult, DesktopUpdateStatus } from './desktop'

const none: DesktopUpdateStatus = { state: 'none' }
const states = new Set(['available', 'downloading', 'downloaded'])

// The shell's message comes through preload; anything malformed counts as no new version.
function parseStatus(value: unknown): DesktopUpdateStatus {
  if (!value || typeof value !== 'object') return none
  const v = value as Record<string, unknown>
  return typeof v.state === 'string' && states.has(v.state) && typeof v.version === 'string' && v.version !== ''
    ? ({ state: v.state, version: v.version } as DesktopUpdateStatus)
    : none
}

// What the desktop shell knows about a new version of the app, kept current; install is undefined in a browser and in older shells.
export function useDesktopUpdate(): { status: DesktopUpdateStatus; install?: () => Promise<DesktopUpdateInstallResult> } {
  const bridge = window.loopNowDesktop
  const supported = typeof bridge?.updateStatus === 'function' && typeof bridge.onUpdateStatus === 'function' && typeof bridge.installUpdate === 'function'
  const [status, setStatus] = useState<DesktopUpdateStatus>(none)
  useEffect(() => {
    if (!supported || !bridge) return
    let live = true
    const unsubscribe = bridge.onUpdateStatus!((next) => setStatus(parseStatus(next)))
    void bridge.updateStatus!().then(
      (first) => live && setStatus(parseStatus(first)),
      () => undefined,
    )
    return () => {
      live = false
      unsubscribe()
    }
  }, [bridge, supported])
  return supported ? { status, install: () => bridge!.installUpdate!() } : { status: none }
}
