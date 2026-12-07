import type { DesktopConfirmRequest, DesktopConfirmResult } from '@/features/desktop/desktop'

// Whether this page can ask for the person's confirmation: only inside the Loop Now app's window, which shows the system's prompt.
export function canConfirmHere(): boolean {
  return typeof window !== 'undefined' && typeof window.loopNowDesktop?.confirmChange === 'function'
}

// Asks the app for a confirmation of one change; an app that throws (a refused call) counts as unavailable.
export async function confirmChange(request: DesktopConfirmRequest): Promise<DesktopConfirmResult> {
  const ask = window.loopNowDesktop?.confirmChange
  if (!ask) return { error: 'unavailable' }
  try {
    const result = await ask(request)
    if (result && typeof result === 'object' && ('confirmation' in result || 'error' in result)) return result
    return { error: 'failed' }
  } catch {
    return { error: 'unavailable' }
  }
}
