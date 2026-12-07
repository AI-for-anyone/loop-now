import { useSyncExternalStore } from 'react'
import type { Schemas } from '@/api/client'
import type { DesktopConfirmResult } from '@/features/desktop/desktop'
import { t } from '@/i18n'

// What the terminal pages say about terminals, people and events, and whether this is a touch screen.

export const terminalName = (terminal: Pick<Schemas['Terminal'], 'name' | 'title' | 'number'>) =>
  terminal.name ?? terminal.title ?? t.terminal.defaultName(terminal.number)

export type ConfirmError = Extract<DesktopConfirmResult, { error: string }>['error']

// What a confirmation that did not come through means for the person.
export const confirmErrorText = (error: ConfirmError) => t.terminal.settings.confirmResult[error]

export const actorText = (actor: Schemas['TerminalActor'] | null) => {
  if (!actor) return t.terminal.settings.usage.nobody
  if (actor.kind === 'computer') return t.terminal.actor.computer
  if (actor.kind === 'configuration') return t.terminal.actor.configuration
  return t.terminal.actor.device(actor.deviceName ?? t.terminal.settings.usage.unknownDevice)
}

export function usageText(event: Schemas['TerminalUsageEvent']): string {
  const copy = t.terminal.settings.usage
  const term = event.terminalNumber !== null ? t.terminal.defaultName(event.terminalNumber) : copy.unknownTerminal
  const device = event.device?.name ?? copy.unknownDevice
  switch (event.kind) {
    case 'enabled':
      return copy.enabled
    case 'disabled':
      return copy.disabled
    case 'device_allowed':
      return copy.device_allowed(device)
    case 'device_disallowed':
      return copy.device_disallowed(device)
    case 'opened':
      return copy.opened(term)
    case 'attached':
      return copy.attached(term)
    case 'closed':
      return copy.closed(term)
    case 'ended':
      return event.endReason ? `${copy.ended(term)} · ${copy.endReason[event.endReason]}` : copy.ended(term)
  }
}

const coarseQuery = '(pointer: coarse)'
const subscribeCoarse = (listener: () => void) => {
  if (typeof window === 'undefined' || !window.matchMedia) return () => undefined
  const query = window.matchMedia(coarseQuery)
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}
const readCoarse = () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(coarseQuery).matches

// Touch screens (phones, tablets) get the key row and a smaller default text size.
export function useTouchScreen(): boolean {
  return useSyncExternalStore(subscribeCoarse, readCoarse, () => false)
}
