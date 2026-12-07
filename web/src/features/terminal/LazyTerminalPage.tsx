import { lazy, Suspense } from 'react'

// The Terminal page carries a terminal emulator (xterm), so it loads only when opened.
const TerminalPage = lazy(() => import('./TerminalPage').then((m) => ({ default: m.TerminalPage })))

export function LazyTerminalPage() {
  return (
    <Suspense fallback={null}>
      <TerminalPage />
    </Suspense>
  )
}
