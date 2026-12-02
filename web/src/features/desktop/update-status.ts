import { useEffect, useState } from 'react'
import type { DesktopBridge, DesktopUpdateInstallResult, DesktopUpdateView } from './desktop'

const states = new Set(['available', 'downloadable', 'downloading', 'downloaded'])

// The shell's message comes through preload; anything malformed counts as no new version, with the switch on and nothing installable.
function parseView(value: unknown): DesktopUpdateView {
  const v = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const automatic = typeof v.automatic === 'boolean' ? v.automatic : true
  const canInstall = v.canInstall === true
  return typeof v.state === 'string' && states.has(v.state) && typeof v.version === 'string' && v.version !== ''
    ? ({ state: v.state, version: v.version, automatic, canInstall } as DesktopUpdateView)
    : { state: 'none', automatic, canInstall }
}

export type DesktopUpdates = {
  view: DesktopUpdateView
  install: () => Promise<DesktopUpdateInstallResult>
  download: () => Promise<'downloading' | 'unavailable'>
  setAutomatic: (on: boolean) => Promise<void>
}

type Bridge = Required<Pick<DesktopBridge, 'updateStatus' | 'onUpdateStatus' | 'installUpdate' | 'downloadUpdate' | 'setAutoUpdate'>>

function updateBridge(): Bridge | undefined {
  const b = window.loopNowDesktop
  return typeof b?.updateStatus === 'function' &&
    typeof b.onUpdateStatus === 'function' &&
    typeof b.installUpdate === 'function' &&
    typeof b.downloadUpdate === 'function' &&
    typeof b.setAutoUpdate === 'function'
    ? (b as Bridge)
    : undefined
}

// What the desktop shell knows about a new version of the app, kept current, with its actions; undefined in a browser and in shells
// older than these calls.
export function useDesktopUpdates(): DesktopUpdates | undefined {
  const bridge = updateBridge()
  const [view, setView] = useState<DesktopUpdateView>(() => parseView(undefined))
  useEffect(() => {
    if (!bridge) return
    let live = true
    const unsubscribe = bridge.onUpdateStatus((next) => setView(parseView(next)))
    void bridge.updateStatus().then(
      (first) => live && setView(parseView(first)),
      () => undefined,
    )
    return () => {
      live = false
      unsubscribe()
    }
  }, [bridge])
  if (!bridge) return undefined
  return {
    view,
    install: () => bridge.installUpdate(),
    download: () => bridge.downloadUpdate(),
    setAutomatic: async (on) => {
      const next = await bridge.setAutoUpdate(on)
      if (next) setView(parseView(next))
    },
  }
}
