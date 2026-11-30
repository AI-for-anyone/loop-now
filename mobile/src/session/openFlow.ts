import { sanitizeNotificationPath } from '../notifications/routing'
import type { RelayClient } from '../relay/client'
import { RelayApiError, type RelayHost } from '../relay/types'
import { isExpectedHostPairUrl } from '../webview/allowlist'
import type { PairedStore } from './pairedStore'

export type OpenHostOutcome =
  | { ok: true; mode: 'direct'; url: string }
  | { ok: true; mode: 'pair'; url: string }
  | { ok: false; reason: 'offline' | 'repair_exhausted' | 'invalid_redirect' }
  | { ok: false; reason: 'relay_error'; error: RelayApiError }

export interface OpenComputerParams {
  userId: string
  host: RelayHost
  relay: Pick<RelayClient, 'openHost'>
  pairedStore: PairedStore
  deviceName?: string | null
  initialPath?: string | null
  forceRepair?: boolean
  signal?: AbortSignal
}

export function hostConsoleUrl(hostname: string, path: string | null | undefined = '/'): string {
  const safePath = sanitizeNotificationPath(path)
  return `https://${hostname}${safePath}`
}

export function hostConsoleRootUrl(hostname: string): string {
  return hostConsoleUrl(hostname, '/')
}

// Decides whether to open a computer directly using its existing device session cookie
// or request a fresh one-time pairing URL from the relay.
export async function resolveOpenComputer(params: OpenComputerParams): Promise<OpenHostOutcome> {
  const {
    userId,
    host,
    relay,
    pairedStore,
    deviceName,
    initialPath,
    forceRepair = false,
    signal,
  } = params
  if (!host.online) {
    return { ok: false, reason: 'offline' }
  }

  if (!forceRepair) {
    const alreadyPaired = await pairedStore.isPaired(userId, host.id, host.hostname)
    if (alreadyPaired) {
      return { ok: true, mode: 'direct', url: hostConsoleUrl(host.hostname, initialPath) }
    }
  }

  try {
    const { redirectTo } = await relay.openHost(host.id, { deviceName, signal })
    if (!isExpectedHostPairUrl(redirectTo, host.hostname)) {
      return { ok: false, reason: 'invalid_redirect' }
    }
    return { ok: true, mode: 'pair', url: redirectTo }
  } catch (error) {
    if (error instanceof RelayApiError) {
      return { ok: false, reason: 'relay_error', error }
    }
    throw error
  }
}

export interface HandleUnauthenticatedParams {
  userId: string
  host: RelayHost
  relay: Pick<RelayClient, 'openHost'>
  pairedStore: PairedStore
  deviceName?: string | null
  alreadyRetriedRepair: boolean
  signal?: AbortSignal
}

// Called when a host WebView reports 401 / pairing gate.
// Clears the stale paired marker and runs one fresh relay open call; stops if a re-pair
// was already attempted in this open cycle so we never loop forever.
export async function recoverFromUnauthenticated(
  params: HandleUnauthenticatedParams,
): Promise<OpenHostOutcome> {
  const { userId, host, relay, pairedStore, deviceName, alreadyRetriedRepair, signal } = params
  await pairedStore.clearHost(userId, host.id)
  if (alreadyRetriedRepair) {
    return { ok: false, reason: 'repair_exhausted' }
  }
  return resolveOpenComputer({
    userId,
    host,
    relay,
    pairedStore,
    deviceName,
    forceRepair: true,
    signal,
  })
}

export async function recordPairingConfirmed(
  userId: string,
  host: Pick<RelayHost, 'id' | 'hostname'>,
  pairedStore: PairedStore,
): Promise<void> {
  await pairedStore.markPaired(userId, host.id, host.hostname)
}
