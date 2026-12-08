import { Platform } from 'react-native'
import * as Notifications from 'expo-notifications'
import type { RelayClient } from '../relay/client'
import type { PushEnvironment, PushPlatform } from '../relay/types'
import { resolveApnsEnvironment } from './apnsEnvironment'
import {
  enabledKindsFromPreferences,
  type NotificationPreferences,
  type NotificationPreferencesStore,
} from './preferencesStore'

export type NotificationPermissionState = 'granted' | 'undetermined' | 'denied' | 'unsupported'

export interface PushNotificationsRuntime {
  platformOS: string
  getPermissionsAsync: () => Promise<{ granted: boolean; canAskAgain: boolean; status: string }>
  requestPermissionsAsync: () => Promise<{ granted: boolean; canAskAgain: boolean; status: string }>
  getDevicePushTokenAsync: () => Promise<{ data: unknown }>
  unregisterForNotificationsAsync: () => Promise<void>
  // iOS: the APNs gateway this build's tokens belong to.
  getPushEnvironmentAsync?: () => Promise<PushEnvironment>
}

export const defaultPushNotificationsRuntime: PushNotificationsRuntime = {
  get platformOS() {
    return Platform.OS
  },
  getPermissionsAsync: () => Notifications.getPermissionsAsync(),
  requestPermissionsAsync: () => Notifications.requestPermissionsAsync(),
  getDevicePushTokenAsync: () => Notifications.getDevicePushTokenAsync(),
  unregisterForNotificationsAsync: () => Notifications.unregisterForNotificationsAsync(),
  getPushEnvironmentAsync: () => resolveApnsEnvironment(),
}

// Android registers FCM tokens, iOS APNs device tokens.
export function getSupportedPushPlatform(platformOS: string): PushPlatform | null {
  if (platformOS === 'android') return 'android'
  if (platformOS === 'ios') return 'ios'
  return null
}

export function normalizePermissionState(
  platformOS: string,
  response: { granted: boolean; canAskAgain?: boolean; status?: string },
): NotificationPermissionState {
  if (!getSupportedPushPlatform(platformOS)) {
    return 'unsupported'
  }
  if (response.granted) return 'granted'
  // Android 13+ reports status "denied" before the app has ever asked, with canAskAgain true; only
  // canAskAgain false means the system will not show its dialog again.
  return response.canAskAgain === false ? 'denied' : 'undetermined'
}

export function extractValidPushToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length < 16 || trimmed.length > 4096) return null
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code <= 0x20 || code >= 0x7f) return null
  }
  return trimmed
}

// The relay refused or missed the token after the system permission was settled. Carries that
// answer, so the app can stop asking once the person allowed notifications even though the relay
// call failed.
export class PushRegistrationError extends Error {
  readonly permission: NotificationPermissionState
  readonly relayError: unknown

  constructor(permission: NotificationPermissionState, relayError: unknown) {
    super(relayError instanceof Error ? relayError.message : 'Push token registration failed.')
    this.name = 'PushRegistrationError'
    this.permission = permission
    this.relayError = relayError
  }
}

export interface SyncPushRegistrationParams {
  userId: string
  prefs: NotificationPreferences
  locale: string
  deviceName: string
  appVersion: string
  relay: Pick<RelayClient, 'registerPushToken' | 'unregisterPushToken'>
  store: NotificationPreferencesStore
  runtime?: PushNotificationsRuntime
  overrideToken?: string | null
  // When true, prompt the system permission dialog if currently undetermined.
  requestPermission?: boolean
}

export interface SyncPushRegistrationResult {
  permission: NotificationPermissionState
  registered: boolean
  token: string | null
}

// Synchronizes this device's push token with the Loop Now relay according to current preferences
// and OS notification permission.
export async function syncPushRegistration(
  params: SyncPushRegistrationParams,
): Promise<SyncPushRegistrationResult> {
  const runtime = params.runtime ?? defaultPushNotificationsRuntime
  const platform = getSupportedPushPlatform(runtime.platformOS)
  if (!platform) {
    return { permission: 'unsupported', registered: false, token: null }
  }

  if (!params.prefs.enabled) {
    const token = await unregisterCurrentPushToken({
      userId: params.userId,
      relay: params.relay,
      store: params.store,
      runtime,
      deleteLocalToken: false,
      freshAuthToken: false,
    })
    const perm = await runtime.getPermissionsAsync()
    return {
      permission: normalizePermissionState(runtime.platformOS, perm),
      registered: false,
      token,
    }
  }

  let permResponse = await runtime.getPermissionsAsync()
  let permission = normalizePermissionState(runtime.platformOS, permResponse)
  // iOS reports "undetermined" before the first ask and canAskAgain false once refused, which the
  // rule below covers as well.
  if (permission === 'undetermined' && params.requestPermission) {
    permResponse = await runtime.requestPermissionsAsync()
    permission = normalizePermissionState(runtime.platformOS, permResponse)
  }
  if (permission !== 'granted') {
    return { permission, registered: false, token: null }
  }

  let token = extractValidPushToken(params.overrideToken)
  if (!token) {
    const deviceToken = await runtime.getDevicePushTokenAsync()
    token = extractValidPushToken(deviceToken?.data)
  }
  if (!token) {
    return { permission, registered: false, token: null }
  }

  const kinds = enabledKindsFromPreferences(params.prefs)
  const environment =
    platform === 'ios' ? await (runtime.getPushEnvironmentAsync ?? resolveApnsEnvironment)() : undefined
  try {
    await params.relay.registerPushToken({
      platform,
      token,
      ...(environment ? { environment } : {}),
      deviceName: params.deviceName,
      appVersion: params.appVersion,
      locale: params.locale,
      kinds,
    })
  } catch (cause) {
    throw new PushRegistrationError(permission, cause)
  }
  await params.store.setLastRegisteredToken(params.userId, token)
  return { permission, registered: true, token }
}

export interface UnregisterPushTokenParams {
  userId: string | null | undefined
  relay: Pick<RelayClient, 'unregisterPushToken'>
  store: NotificationPreferencesStore
  runtime?: PushNotificationsRuntime
  knownToken?: string | null
  // True on sign-out: also deletes the device's FCM token (Android) or unregisters from APNs (iOS), so
  // the phone gets nothing more for this account even if the relay call fails.
  deleteLocalToken: boolean
  // True on sign-out: requests a fresh Clerk session token and suppresses 401 sign-out callbacks.
  freshAuthToken: boolean
  // True after the account was deleted: the relay already forgot this phone, and any relay call with
  // this person's session now would make a new, empty account. Only the local token is dropped.
  skipRelay?: boolean
}

// Unregisters this phone's push token at the relay, optionally dropping the local push token too.
// Every step runs even if an earlier step fails, returning the first error if any occurred.
export async function unregisterCurrentPushToken(
  params: UnregisterPushTokenParams,
): Promise<string | null> {
  const runtime = params.runtime ?? defaultPushNotificationsRuntime
  const platform = getSupportedPushPlatform(runtime.platformOS)
  const errors: unknown[] = []

  let token = params.skipRelay ? null : extractValidPushToken(params.knownToken)
  if (!token && !params.skipRelay && params.userId) {
    token = extractValidPushToken(await params.store.getLastRegisteredToken(params.userId))
  }
  if (!token && !params.skipRelay && platform) {
    try {
      const perm = await runtime.getPermissionsAsync()
      if (perm.granted) {
        const fetched = await runtime.getDevicePushTokenAsync()
        token = extractValidPushToken(fetched?.data)
      }
    } catch {
      // Ignore push token lookup errors during unregister/sign-out.
    }
  }

  if (token) {
    try {
      await params.relay.unregisterPushToken(token, {
        skipCache: params.freshAuthToken,
        suppressUnauthorizedCallback: params.freshAuthToken,
      })
    } catch (err) {
      errors.push(err)
    }
  }

  if (params.deleteLocalToken && platform) {
    try {
      await runtime.unregisterForNotificationsAsync()
    } catch (err) {
      errors.push(err)
    }
  }

  if (params.userId) {
    try {
      await params.store.clearLastRegisteredToken(params.userId)
    } catch (err) {
      errors.push(err)
    }
  }

  if (errors.length > 0) {
    throw errors[0]
  }
  return token
}
