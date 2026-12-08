import { RelayApiError } from '../relay/types'
import { createMemoryStorage } from '../session/pairedStore'
import {
  createNotificationPreferencesStore,
  defaultNotificationPreferences,
} from './preferencesStore'
import {
  getSupportedPushPlatform,
  normalizePermissionState,
  syncPushRegistration,
  unregisterCurrentPushToken,
  type PushNotificationsRuntime,
} from './pushManager'

const APNS_TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'

function makeIosRuntime(overrides: Partial<PushNotificationsRuntime> = {}): PushNotificationsRuntime {
  return makeRuntime({
    platformOS: 'ios',
    getDevicePushTokenAsync: jest.fn(async () => ({ data: APNS_TOKEN })),
    getPushEnvironmentAsync: jest.fn(async () => 'sandbox' as const),
    ...overrides,
  })
}

function makeRuntime(overrides: Partial<PushNotificationsRuntime> = {}): PushNotificationsRuntime {
  return {
    platformOS: 'android',
    getPermissionsAsync: jest.fn(async () => ({
      granted: true,
      canAskAgain: true,
      status: 'granted',
    })),
    requestPermissionsAsync: jest.fn(async () => ({
      granted: true,
      canAskAgain: true,
      status: 'granted',
    })),
    getDevicePushTokenAsync: jest.fn(async () => ({
      data: 'fcm-device-token-abcdef1234567890',
    })),
    unregisterForNotificationsAsync: jest.fn(async () => {}),
    ...overrides,
  }
}

function makeRelayMock() {
  return {
    registerPushToken: jest.fn(async () => ({
      platform: 'android' as const,
      environment: null,
      deviceName: 'Pixel 9 · Loop Now app',
      appVersion: '0.1.0',
      locale: 'en',
      kinds: ['approval_requested' as const],
      createdAt: '2026-11-30T12:00:00.000Z',
      updatedAt: '2026-11-30T12:00:00.000Z',
    })),
    unregisterPushToken: jest.fn(async () => {}),
  }
}

describe('pushManager', () => {
  it('registers the Android FCM token with deviceName, appVersion, locale, and enabled kinds', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    const relay = makeRelayMock()
    const runtime = makeRuntime()

    const result = await syncPushRegistration({
      userId: 'user_1',
      prefs: defaultNotificationPreferences(),
      locale: 'zh-CN',
      deviceName: 'Pixel 9 · Loop Now app',
      appVersion: '0.1.0',
      relay,
      store,
      runtime,
    })

    expect(result).toEqual({
      permission: 'granted',
      registered: true,
      token: 'fcm-device-token-abcdef1234567890',
    })
    expect(relay.registerPushToken).toHaveBeenCalledWith({
      platform: 'android',
      token: 'fcm-device-token-abcdef1234567890',
      deviceName: 'Pixel 9 · Loop Now app',
      appVersion: '0.1.0',
      locale: 'zh-CN',
      kinds: ['approval_requested', 'question_asked', 'task_finished', 'task_blocked'],
    })
    expect(await store.getLastRegisteredToken('user_1')).toBe('fcm-device-token-abcdef1234567890')
  })

  it('uses an override token (from addPushTokenListener) without calling getDevicePushTokenAsync', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    const relay = makeRelayMock()
    const runtime = makeRuntime()

    const result = await syncPushRegistration({
      userId: 'user_1',
      prefs: defaultNotificationPreferences(),
      locale: 'en-US',
      deviceName: 'Pixel 9 · Loop Now app',
      appVersion: '0.1.0',
      relay,
      store,
      runtime,
      overrideToken: 'fcm-rotated-token-99999999999999',
    })

    expect(result.registered).toBe(true)
    expect(result.token).toBe('fcm-rotated-token-99999999999999')
    expect(runtime.getDevicePushTokenAsync).not.toHaveBeenCalled()
    expect(relay.registerPushToken).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'fcm-rotated-token-99999999999999' }),
    )
    expect(await store.getLastRegisteredToken('user_1')).toBe('fcm-rotated-token-99999999999999')
  })

  it('requests permission only when requestPermission is true and stops when denied', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    const relay = makeRelayMock()
    const runtime = makeRuntime({
      getPermissionsAsync: jest.fn(async () => ({
        granted: false,
        canAskAgain: true,
        status: 'undetermined',
      })),
      requestPermissionsAsync: jest.fn(async () => ({
        granted: false,
        canAskAgain: false,
        status: 'denied',
      })),
    })

    // Passive sync does not prompt the OS dialog.
    const passive = await syncPushRegistration({
      userId: 'user_1',
      prefs: defaultNotificationPreferences(),
      locale: 'en-US',
      deviceName: 'Pixel 9 · Loop Now app',
      appVersion: '0.1.0',
      relay,
      store,
      runtime,
      requestPermission: false,
    })
    expect(passive).toEqual({ permission: 'undetermined', registered: false, token: null })
    expect(runtime.requestPermissionsAsync).not.toHaveBeenCalled()
    expect(relay.registerPushToken).not.toHaveBeenCalled()

    // Explicit user action prompts the OS dialog; denied skips token registration.
    const prompted = await syncPushRegistration({
      userId: 'user_1',
      prefs: defaultNotificationPreferences(),
      locale: 'en-US',
      deviceName: 'Pixel 9 · Loop Now app',
      appVersion: '0.1.0',
      relay,
      store,
      runtime,
      requestPermission: true,
    })
    expect(prompted).toEqual({ permission: 'denied', registered: false, token: null })
    expect(runtime.requestPermissionsAsync).toHaveBeenCalledTimes(1)
    expect(relay.registerPushToken).not.toHaveBeenCalled()
  })

  it('treats an Android permission that is not granted but can still be asked as requestable', () => {
    // Android 13+ reports status "denied" with canAskAgain true before the app has ever asked.
    expect(
      normalizePermissionState('android', { granted: false, status: 'denied', canAskAgain: true }),
    ).toBe('undetermined')
    expect(
      normalizePermissionState('android', { granted: false, status: 'undetermined', canAskAgain: true }),
    ).toBe('undetermined')
    expect(
      normalizePermissionState('android', { granted: false, status: 'denied', canAskAgain: false }),
    ).toBe('denied')
    expect(
      normalizePermissionState('android', { granted: true, status: 'granted', canAskAgain: true }),
    ).toBe('granted')
    expect(
      normalizePermissionState('web', { granted: false, status: 'denied', canAskAgain: true }),
    ).toBe('unsupported')
  })

  it('asks the system on Android 13+ before the first request (status "denied", canAskAgain true) and registers once granted', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    const relay = makeRelayMock()
    const runtime = makeRuntime({
      getPermissionsAsync: jest.fn(async () => ({
        granted: false,
        canAskAgain: true,
        status: 'denied',
      })),
      requestPermissionsAsync: jest.fn(async () => ({
        granted: true,
        canAskAgain: true,
        status: 'granted',
      })),
    })

    const result = await syncPushRegistration({
      userId: 'user_1',
      prefs: defaultNotificationPreferences(),
      locale: 'en-US',
      deviceName: 'Pixel 9 · Loop Now app',
      appVersion: '0.1.0',
      relay,
      store,
      runtime,
      requestPermission: true,
    })

    expect(runtime.requestPermissionsAsync).toHaveBeenCalledTimes(1)
    expect(result).toEqual({
      permission: 'granted',
      registered: true,
      token: 'fcm-device-token-abcdef1234567890',
    })
    expect(relay.registerPushToken).toHaveBeenCalledTimes(1)
  })

  it('does not ask the system again once Android says it cannot ask again', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    const relay = makeRelayMock()
    const runtime = makeRuntime({
      getPermissionsAsync: jest.fn(async () => ({
        granted: false,
        canAskAgain: false,
        status: 'denied',
      })),
    })

    const result = await syncPushRegistration({
      userId: 'user_1',
      prefs: defaultNotificationPreferences(),
      locale: 'en-US',
      deviceName: 'Pixel 9 · Loop Now app',
      appVersion: '0.1.0',
      relay,
      store,
      runtime,
      requestPermission: true,
    })

    expect(result).toEqual({ permission: 'denied', registered: false, token: null })
    expect(runtime.requestPermissionsAsync).not.toHaveBeenCalled()
    expect(relay.registerPushToken).not.toHaveBeenCalled()
  })

  it('unregisters at the relay when master notifications switch is turned off', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    await store.setLastRegisteredToken('user_1', 'fcm-stored-token-1234567890')
    const relay = makeRelayMock()
    const runtime = makeRuntime()

    const result = await syncPushRegistration({
      userId: 'user_1',
      prefs: { ...defaultNotificationPreferences(), enabled: false },
      locale: 'en-US',
      deviceName: 'Pixel 9 · Loop Now app',
      appVersion: '0.1.0',
      relay,
      store,
      runtime,
    })

    expect(result.registered).toBe(false)
    expect(relay.unregisterPushToken).toHaveBeenCalledWith('fcm-stored-token-1234567890', {
      skipCache: false,
      suppressUnauthorizedCallback: false,
    })
    // Toggling off in Settings does not destroy the local FCM token so re-enabling is instant.
    expect(runtime.unregisterForNotificationsAsync).not.toHaveBeenCalled()
    expect(await store.getLastRegisteredToken('user_1')).toBeNull()
  })

  it('on sign-out unregisters with a fresh auth token AND deletes the local FCM token even if relay DELETE fails', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    await store.setLastRegisteredToken('user_1', 'fcm-signout-token-1234567890')
    const relay = makeRelayMock()
    relay.unregisterPushToken.mockRejectedValueOnce(new Error('network down'))
    const runtime = makeRuntime()

    await expect(
      unregisterCurrentPushToken({
        userId: 'user_1',
        relay,
        store,
        runtime,
        deleteLocalToken: true,
        freshAuthToken: true,
      }),
    ).rejects.toThrow('network down')

    expect(relay.unregisterPushToken).toHaveBeenCalledWith('fcm-signout-token-1234567890', {
      skipCache: true,
      suppressUnauthorizedCallback: true,
    })
    expect(runtime.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1)
    expect(await store.getLastRegisteredToken('user_1')).toBeNull()
  })
  it('after the account was deleted drops only the local token and never calls the relay', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    await store.setLastRegisteredToken('user_1', 'fcm-deleted-account-token-1234567890')
    const relay = makeRelayMock()
    const runtime = makeRuntime()

    await expect(
      unregisterCurrentPushToken({
        userId: 'user_1',
        relay,
        store,
        runtime,
        knownToken: 'fcm-deleted-account-token-1234567890',
        deleteLocalToken: true,
        freshAuthToken: true,
        skipRelay: true,
      }),
    ).resolves.toBeNull()

    expect(relay.unregisterPushToken).not.toHaveBeenCalled()
    expect(runtime.getDevicePushTokenAsync).not.toHaveBeenCalled()
    expect(runtime.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1)
    expect(await store.getLastRegisteredToken('user_1')).toBeNull()
  })
  it('supports Android and iOS, nothing else', () => {
    expect(getSupportedPushPlatform('android')).toBe('android')
    expect(getSupportedPushPlatform('ios')).toBe('ios')
    expect(getSupportedPushPlatform('web')).toBeNull()
    expect(normalizePermissionState('web', { granted: true })).toBe('unsupported')
  })

  it('reads iOS permission states: never asked, granted, refused', () => {
    expect(
      normalizePermissionState('ios', { granted: false, canAskAgain: true, status: 'undetermined' }),
    ).toBe('undetermined')
    expect(
      normalizePermissionState('ios', { granted: true, canAskAgain: true, status: 'granted' }),
    ).toBe('granted')
    expect(
      normalizePermissionState('ios', { granted: false, canAskAgain: false, status: 'denied' }),
    ).toBe('denied')
  })

  it('registers the iOS APNs token with platform ios and the build environment', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    const relay = makeRelayMock()
    const runtime = makeIosRuntime({
      getPermissionsAsync: jest.fn(async () => ({
        granted: false,
        canAskAgain: true,
        status: 'undetermined',
      })),
    })

    const result = await syncPushRegistration({
      userId: 'user_1',
      prefs: defaultNotificationPreferences(),
      locale: 'en-US',
      deviceName: 'iPhone 17 · Loop Now app',
      appVersion: '0.1.0',
      relay,
      store,
      runtime,
      requestPermission: true,
    })

    expect(runtime.requestPermissionsAsync).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ permission: 'granted', registered: true, token: APNS_TOKEN })
    expect(relay.registerPushToken).toHaveBeenCalledWith({
      platform: 'ios',
      token: APNS_TOKEN,
      environment: 'sandbox',
      deviceName: 'iPhone 17 · Loop Now app',
      appVersion: '0.1.0',
      locale: 'en-US',
      kinds: ['approval_requested', 'question_asked', 'task_finished', 'task_blocked'],
    })
    expect(await store.getLastRegisteredToken('user_1')).toBe(APNS_TOKEN)
  })

  it('sends production for TestFlight and App Store builds', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    const relay = makeRelayMock()
    const runtime = makeIosRuntime({
      getPushEnvironmentAsync: jest.fn(async () => 'production' as const),
    })

    await syncPushRegistration({
      userId: 'user_1',
      prefs: defaultNotificationPreferences(),
      locale: 'zh-CN',
      deviceName: 'iPhone 17 · Loop Now app',
      appVersion: '0.1.0',
      relay,
      store,
      runtime,
    })

    expect(relay.registerPushToken).toHaveBeenCalledWith(
      expect.objectContaining({ platform: 'ios', environment: 'production' }),
    )
  })

  it('keeps the system answer but no registered token when the relay refuses iOS tokens', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    const relay = makeRelayMock()
    relay.registerPushToken.mockRejectedValueOnce(
      new RelayApiError({ status: 400, code: 'invalid_request' }),
    )
    const runtime = makeIosRuntime()

    await expect(
      syncPushRegistration({
        userId: 'user_1',
        prefs: defaultNotificationPreferences(),
        locale: 'en-US',
        deviceName: 'iPhone 17 · Loop Now app',
        appVersion: '0.1.0',
        relay,
        store,
        runtime,
      }),
    ).rejects.toMatchObject({
      name: 'PushRegistrationError',
      permission: 'granted',
      relayError: { status: 400, code: 'invalid_request' },
    })
    expect(await store.getLastRegisteredToken('user_1')).toBeNull()
  })

  it('on iOS sign-out unregisters at the relay and from APNs', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    await store.setLastRegisteredToken('user_1', APNS_TOKEN)
    const relay = makeRelayMock()
    const runtime = makeIosRuntime()

    await unregisterCurrentPushToken({
      userId: 'user_1',
      relay,
      store,
      runtime,
      deleteLocalToken: true,
      freshAuthToken: true,
    })

    expect(relay.unregisterPushToken).toHaveBeenCalledWith(APNS_TOKEN, {
      skipCache: true,
      suppressUnauthorizedCallback: true,
    })
    expect(runtime.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1)
    expect(await store.getLastRegisteredToken('user_1')).toBeNull()
  })
})
