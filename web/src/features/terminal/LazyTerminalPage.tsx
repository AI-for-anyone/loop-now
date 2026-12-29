import { lazy, Suspense } from 'react'

// The terminals carry a terminal emulator (xterm), so they load only when opened.
const TerminalPage = lazy(() => import('./TerminalPage').then((m) => ({ default: m.TerminalPage })))
const TerminalPanel = lazy(() => import('./TerminalPage').then((m) => ({ default: m.TerminalPanel })))

export function LazyTerminalPage() {
  return (
    <Suspense fallback={null}>
      <TerminalPage />
    </Suspense>
  )
}

export function LazyTerminalPanel() {
  return (
    <Suspense fallback={null}>
      <TerminalPanel />
    </Suspense>
  )
}
