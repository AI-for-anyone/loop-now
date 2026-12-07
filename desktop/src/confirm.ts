// The person's confirmation of a change only they may make on this computer: turning the terminal on, and allowing a device paired with a
// code to use it. A request to the server's local API proves nothing about who sent it (an Agent's shell can send the same request), so the
// server takes such a change only with a confirmation, and only this app can ask it for one, through its own channel (channel.ts). The app
// asks only after the person passed the system's own prompt (Touch ID, or the login password) shown with what the change is, and only for
// the console page in its window. Kept free of Electron so the checks run in unit tests; the wiring is in main.ts.
export const confirmChannel = 'loop-now:confirm'

export type ConfirmRequest = { action: 'enable_terminal' } | { action: 'allow_device_terminal'; deviceId: string; deviceName: string }

// cancelled: the person cancelled the prompt or did not pass it; unavailable: this app cannot confirm here (no prompt on this system, or the
// server has no channel); busy: a prompt is already open; failed: the server did not give a confirmation.
export type ConfirmResult = { confirmation: string } | { error: 'cancelled' | 'unavailable' | 'busy' | 'failed' }

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// The device's name is shown in the prompt: at most 64 characters, without control or direction characters that could disguise it.
const unsafeName = /[\p{Cc}\p{Cf}\u2028\u2029]/u

export function parseConfirmRequest(value: unknown): ConfirmRequest | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as Record<string, unknown>
  if (v.action === 'enable_terminal') return { action: 'enable_terminal' }
  if (v.action !== 'allow_device_terminal') return undefined
  if (typeof v.deviceId !== 'string' || !uuidPattern.test(v.deviceId)) return undefined
  if (typeof v.deviceName !== 'string') return undefined
  const deviceName = v.deviceName.trim()
  if (!deviceName || [...deviceName].length > 64 || unsafeName.test(deviceName)) return undefined
  return { action: 'allow_device_terminal', deviceId: v.deviceId.toLowerCase(), deviceName }
}

type Options<E> = {
  // Whether the call comes from the console page that the server serves in the window.
  trusted: (event: E) => boolean
  // Shows the system's own prompt with reason; resolves when the person passed it, rejects otherwise. Undefined where the system has none.
  prompt?: (reason: string) => Promise<void>
  // What the prompt says the change is ("… is trying to <reason>").
  reason: (request: ConfirmRequest) => string
  // Asks the server for a confirmation of the change; undefined when the server has no channel.
  ask: (request: ConfirmRequest) => Promise<string | undefined>
  // Brings the window forward before the prompt.
  focus?: () => void
  note?: (text: string) => void
}

// The handler for ipcMain.handle. A call that is not from the console page is refused without showing anything.
export function confirmHandler<E>(o: Options<E>): (event: E, value: unknown) => Promise<ConfirmResult> {
  let busy = false
  return async (event, value) => {
    if (!o.trusted(event)) throw new Error('Refused: the call does not come from the console page')
    const request = parseConfirmRequest(value)
    if (!request) throw new Error('Refused: malformed request')
    if (!o.prompt) return { error: 'unavailable' }
    if (busy) return { error: 'busy' }
    busy = true
    try {
      o.focus?.()
      try {
        await o.prompt(o.reason(request))
      } catch {
        o.note?.(`The person did not confirm: ${request.action}`)
        return { error: 'cancelled' }
      }
      let confirmation: string | undefined
      try {
        confirmation = await o.ask(request)
      } catch (err) {
        o.note?.(`The server gave no confirmation: ${(err as Error).message}`)
        return { error: 'failed' }
      }
      if (confirmation === undefined) return { error: 'unavailable' }
      o.note?.(`The person confirmed: ${request.action}`)
      return { confirmation }
    } finally {
      busy = false
    }
  }
}

// The request on the channel for a change.
export function channelRequest(request: ConfirmRequest): Record<string, unknown> {
  return request.action === 'enable_terminal'
    ? { type: 'confirmation', action: 'enable_terminal' }
    : { type: 'confirmation', action: 'allow_device_terminal', deviceId: request.deviceId }
}
