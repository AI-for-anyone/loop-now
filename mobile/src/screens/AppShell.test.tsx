import { Alert, AppState, Platform, type AlertButton, type AppStateStatus } from 'react-native'
import * as Notifications from 'expo-notifications'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import { enUS } from '../i18n/en-US'
import type { RelayHost } from '../relay/types'
import { AppShell } from './AppShell'

const mockAuthState = {
  isLoaded: true,
  isSignedIn: true,
  userId: 'user_test_1' as string | null,
  getToken: jest.fn<Promise<string | null>, [{ skipCache?: boolean }?]>(),
  signOut: jest.fn<Promise<void>, []>(),
}

const mockUserState = {
  user: {
    primaryEmailAddress: { emailAddress: 'alex@example.com' },
    fullName: 'Alex',
    username: null,
    delete: jest.fn<Promise<void>, []>(),
  },
}

jest.mock('@clerk/expo', () => ({
  useAuth: () => mockAuthState,
  useUser: () => mockUserState,
  useClerk: () => ({ client: null, setActive: jest.fn() }),
  useSSO: () => ({ startSSOFlow: jest.fn() }),
  useSignIn: () => ({
    signIn: {
      status: 'needs_identifier',
      emailCode: { sendCode: jest.fn(), verifyCode: jest.fn() },
      mfa: { sendEmailCode: jest.fn(), verifyEmailCode: jest.fn() },
      finalize: jest.fn(),
      reset: jest.fn(),
    },
    fetchStatus: 'idle',
  }),
  useSignUp: () => ({
    signUp: {
      status: 'missing_requirements',
      create: jest.fn(),
      verifications: { sendEmailCode: jest.fn(), verifyEmailCode: jest.fn() },
      finalize: jest.fn(),
      reset: jest.fn(),
    },
    fetchStatus: 'idle',
  }),
}))

const mockSecureStoreMap = new Map<string, string>()

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureStoreMap.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStoreMap.set(key, value)
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStoreMap.delete(key)
  }),
}))

jest.mock('expo-device', () => ({
  modelName: 'Pixel 9',
}))

const mockClearWebViewSessionData = jest.fn(async () => {})
jest.mock('../webview/webViewSession', () => ({
  clearWebViewSessionData: () => mockClearWebViewSessionData(),
}))

const mockWebViewInstances: Array<{
  uri: string | undefined
  onMessage?: (event: { nativeEvent: { data: string } }) => void
}> = []

jest.mock('react-native-webview', () => {
  const React = jest.requireActual('react') as typeof import('react')
  const { View } = jest.requireActual('react-native') as typeof import('react-native')
  const MockWebView = React.forwardRef(function MockWebView(
    props: {
      source?: { uri?: string }
      onMessage?: (event: { nativeEvent: { data: string } }) => void
    },
    _ref: React.Ref<unknown>,
  ) {
    mockWebViewInstances.push({ uri: props.source?.uri, onMessage: props.onMessage })
    return React.createElement(View, { testID: `mock-webview-${props.source?.uri ?? 'none'}` })
  })
  return { __esModule: true, WebView: MockWebView, default: MockWebView }
})

const HOST: RelayHost = {
  id: 'host-1',
  name: 'Studio Mac',
  hostname: 'studio.loop-now.app',
  url: 'https://studio.loop-now.app',
  online: true,
  lastSeenAt: '2026-11-30T06:00:00.000Z',
}

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeNotification(overrides: {
  eventId?: string
  kind?: string
  path?: string
  title?: string
  body?: string
} = {}) {
  return {
    date: 1796040000000,
    request: {
      identifier: overrides.eventId ?? 'notif-1',
      content: {
        title: overrides.title ?? 'loop-now-backend needs your approval',
        body: overrides.body ?? 'Run a command · loop-now · Studio Mac',
        subtitle: null,
        categoryIdentifier: null,
        sound: 'default' as const,
        threadIdentifier: null,
        data: {
          type: 'host_event',
          hostId: HOST.id,
          hostname: HOST.hostname,
          kind: overrides.kind ?? 'approval_requested',
          path: overrides.path ?? '/p/loop-now/agents/a1/chat#run-55',
          count: '1',
          eventId: overrides.eventId ?? 'evt-55',
          createdAt: '2026-11-30T12:00:00.000Z',
        },
      },
      trigger: { type: 'push' as const },
    },
  }
}

describe('AppShell', () => {
  const originalFetch = globalThis.fetch
  const originalPlatformOS = Platform.OS
  const notificationsMock = Notifications as unknown as {
    setNotificationChannelAsync: jest.Mock
    setNotificationCategoryAsync: jest.Mock
    getPermissionsAsync: jest.Mock
    requestPermissionsAsync: jest.Mock
    getDevicePushTokenAsync: jest.Mock
    unregisterForNotificationsAsync: jest.Mock
    addPushTokenListener: jest.Mock
    addNotificationReceivedListener: jest.Mock
    addNotificationResponseReceivedListener: jest.Mock
    getLastNotificationResponse: jest.Mock
    clearLastNotificationResponse: jest.Mock
  }

  let tokenListener: ((token: { type: string; data: string }) => void) | null = null
  let receivedListener: ((notification: unknown) => void) | null = null
  let responseListener: ((response: unknown) => void) | null = null

  beforeEach(() => {
    jest.clearAllMocks()
    mockSecureStoreMap.clear()
    mockWebViewInstances.length = 0
    tokenListener = null
    receivedListener = null
    responseListener = null
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true })

    mockAuthState.isLoaded = true
    mockAuthState.isSignedIn = true
    mockAuthState.userId = 'user_test_1'
    mockAuthState.getToken.mockResolvedValue('clerk-tok')
    mockAuthState.signOut.mockResolvedValue(undefined)
    mockUserState.user.delete.mockResolvedValue(undefined)

    // What Android 13+ reports before the app has ever asked for the notification permission.
    notificationsMock.getPermissionsAsync.mockResolvedValue({
      granted: false,
      canAskAgain: true,
      status: 'denied',
    })
    notificationsMock.requestPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      status: 'granted',
    })
    notificationsMock.getDevicePushTokenAsync.mockResolvedValue({
      type: 'android',
      data: 'fcm-token-initial-1234567890',
    })
    notificationsMock.unregisterForNotificationsAsync.mockResolvedValue(undefined)
    notificationsMock.getLastNotificationResponse.mockReturnValue(null)
    notificationsMock.addPushTokenListener.mockImplementation(
      (cb: (token: { type: string; data: string }) => void) => {
        tokenListener = cb
        return { remove: jest.fn() }
      },
    )
    notificationsMock.addNotificationReceivedListener.mockImplementation(
      (cb: (notification: unknown) => void) => {
        receivedListener = cb
        return { remove: jest.fn() }
      },
    )
    notificationsMock.addNotificationResponseReceivedListener.mockImplementation(
      (cb: (response: unknown) => void) => {
        responseListener = cb
        return { remove: jest.fn() }
      },
    )

    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.endsWith('/v1/app/hosts') && method === 'GET') {
        return jsonRes(200, { hosts: [HOST] })
      }
      if (url.includes('/v1/app/open/') && method === 'POST') {
        return jsonRes(200, { redirectTo: 'https://studio.loop-now.app/pair#tap-code' })
      }
      if (url.endsWith('/v1/app/push-tokens') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          locale?: string
          kinds?: string[]
        }
        return jsonRes(201, {
          pushToken: {
            platform: 'android',
            deviceName: 'Pixel 9 · Loop Now app',
            appVersion: '0.1.0',
            locale: body.locale ?? 'en',
            kinds: body.kinds ?? ['approval_requested'],
            createdAt: '2026-11-30T12:00:00.000Z',
            updatedAt: '2026-11-30T12:00:00.000Z',
          },
        })
      }
      if (url.endsWith('/v1/app/push-tokens') && method === 'DELETE') {
        return new Response(null, { status: 204 })
      }
      return jsonRes(404, { error: { code: 'not_found' } })
    }) as unknown as typeof fetch
  })

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalPlatformOS, configurable: true })
    globalThis.fetch = originalFetch
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('loads computers on mount, refreshes every 30 s while visible, and refreshes on foreground return', async () => {
    jest.useFakeTimers()
    let appStateListener: ((state: AppStateStatus) => void) | null = null
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      appStateListener = listener as (state: AppStateStatus) => void
      return { remove: jest.fn() }
    })

    const { getByText } = await render(<AppShell />)
    await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)

    await act(async () => {
      jest.advanceTimersByTime(30_000)
    })
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)

    await act(async () => {
      appStateListener?.('background')
      appStateListener?.('active')
    })
    expect(globalThis.fetch).toHaveBeenCalledTimes(3)
  })

  it('asks permission after sign-in, registers FCM token, re-registers on token rotation and kind changes, and unregisters when toggled off', async () => {
    const fetchSpy = globalThis.fetch as jest.Mock
    const { getByTestId, getByText } = await render(<AppShell />)
    await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())

    // Android notification channels were created for approvals, questions, tasks, replies.
    expect(notificationsMock.setNotificationChannelAsync).toHaveBeenCalledTimes(4)

    // One-line permission prompt appears on Android 13+ when undetermined; tapping Allow requests permission & registers.
    await waitFor(() => expect(getByTestId('notification-permission-prompt')).toBeTruthy())
    await fireEvent.press(getByTestId('notification-prompt-allow'))

    await waitFor(() => {
      const postCalls = fetchSpy.mock.calls.filter(
        ([u, init]: [string, RequestInit]) =>
          u.endsWith('/v1/app/push-tokens') && init?.method === 'POST',
      )
      expect(postCalls).toHaveLength(1)
    })
    const firstPostBody = JSON.parse(
      String(
        fetchSpy.mock.calls.find(
          ([u, init]: [string, RequestInit]) =>
            u.endsWith('/v1/app/push-tokens') && init?.method === 'POST',
        )?.[1]?.body,
      ),
    )
    expect(firstPostBody).toEqual({
      platform: 'android',
      token: 'fcm-token-initial-1234567890',
      deviceName: 'Pixel 9 · Loop Now app',
      appVersion: '0.1.0',
      locale: 'en-US',
      kinds: ['approval_requested', 'question_asked', 'task_finished', 'task_blocked'],
    })

    // Token rotation via addPushTokenListener re-registers immediately without re-calling getDevicePushTokenAsync.
    notificationsMock.getPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      status: 'granted',
    })
    notificationsMock.getDevicePushTokenAsync.mockClear()
    await act(async () => {
      tokenListener?.({ type: 'android', data: 'fcm-token-rotated-9876543210' })
    })
    await waitFor(() => {
      const postCalls = fetchSpy.mock.calls.filter(
        ([u, init]: [string, RequestInit]) =>
          u.endsWith('/v1/app/push-tokens') && init?.method === 'POST',
      )
      expect(postCalls).toHaveLength(2)
    })
    expect(notificationsMock.getDevicePushTokenAsync).not.toHaveBeenCalled()

    // In Settings, enabling reply_finished re-registers with the updated kinds list.
    await fireEvent.press(getByTestId('open-settings-button'))
    await fireEvent(getByTestId('settings-kind-reply_finished'), 'valueChange', true)
    await waitFor(() => {
      const postCalls = fetchSpy.mock.calls.filter(
        ([u, init]: [string, RequestInit]) =>
          u.endsWith('/v1/app/push-tokens') && init?.method === 'POST',
      )
      expect(postCalls).toHaveLength(3)
      const latestBody = JSON.parse(String(postCalls[2]?.[1]?.body))
      expect(latestBody.kinds).toContain('reply_finished')
      expect(latestBody.token).toBe('fcm-token-rotated-9876543210')
    })

    // Turning master notifications switch off unregisters the token from the relay.
    await fireEvent(getByTestId('settings-notifications-toggle'), 'valueChange', false)
    await waitFor(() => {
      const delCalls = fetchSpy.mock.calls.filter(
        ([u, init]: [string, RequestInit]) =>
          u.endsWith('/v1/app/push-tokens') && init?.method === 'DELETE',
      )
      expect(delCalls).toHaveLength(1)
      expect(JSON.parse(String(delCalls[0]?.[1]?.body))).toEqual({
        token: 'fcm-token-rotated-9876543210',
      })
    })
  })

  it('asks the system again when the notifications switch is turned back on and Android can still ask', async () => {
    const fetchSpy = globalThis.fetch as jest.Mock
    const { getByTestId, getByText } = await render(<AppShell />)
    await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())
    await waitFor(() => expect(getByTestId('notification-permission-prompt')).toBeTruthy())
    expect(notificationsMock.requestPermissionsAsync).not.toHaveBeenCalled()

    await fireEvent.press(getByTestId('open-settings-button'))
    await fireEvent(getByTestId('settings-notifications-toggle'), 'valueChange', false)
    expect(notificationsMock.requestPermissionsAsync).not.toHaveBeenCalled()

    await fireEvent(getByTestId('settings-notifications-toggle'), 'valueChange', true)
    await waitFor(() => expect(notificationsMock.requestPermissionsAsync).toHaveBeenCalledTimes(1))
    await waitFor(() => {
      const postCalls = fetchSpy.mock.calls.filter(
        ([u, init]: [string, RequestInit]) =>
          u.endsWith('/v1/app/push-tokens') && init?.method === 'POST',
      )
      expect(postCalls).toHaveLength(1)
    })
  })

  // The system permission dialog moves the app to the background and back while
  // requestPermissionsAsync is still pending.
  function deferPermissionRequest() {
    let resolve: (value: { granted: boolean; canAskAgain: boolean; status: string }) => void = () => {}
    notificationsMock.requestPermissionsAsync.mockImplementation(
      () =>
        new Promise((res) => {
          resolve = res
        }),
    )
    let appStateListener: ((state: AppStateStatus) => void) | null = null
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      appStateListener = listener as (state: AppStateStatus) => void
      return { remove: jest.fn() }
    })
    return {
      answer: (value: { granted: boolean; canAskAgain: boolean; status: string }) => resolve(value),
      dialogShownAndClosed: () => {
        appStateListener?.('background')
        appStateListener?.('active')
      },
    }
  }

  it('dismisses the card and keeps the controls usable when the system dialog is refused', async () => {
    const dialog = deferPermissionRequest()
    const { getByTestId, getByText, queryByTestId } = await render(<AppShell />)
    await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())
    await waitFor(() => expect(getByTestId('notification-permission-prompt')).toBeTruthy())

    await fireEvent.press(getByTestId('notification-prompt-allow'))
    await waitFor(() => expect(notificationsMock.requestPermissionsAsync).toHaveBeenCalledTimes(1))
    await act(async () => {
      dialog.dialogShownAndClosed()
    })
    await act(async () => {
      dialog.answer({ granted: false, canAskAgain: true, status: 'denied' })
    })

    await waitFor(() => expect(queryByTestId('notification-permission-prompt')).toBeNull())
    await fireEvent.press(getByTestId('open-settings-button'))
    expect(getByTestId('settings-notifications-toggle')).toBeEnabled()
    expect(getByTestId('settings-kind-approval_requested')).toBeEnabled()

    // Turning the switch off and on asks the system again.
    dialog.dialogShownAndClosed = () => {}
    notificationsMock.requestPermissionsAsync.mockResolvedValue({
      granted: false,
      canAskAgain: false,
      status: 'denied',
    })
    await fireEvent(getByTestId('settings-notifications-toggle'), 'valueChange', false)
    await fireEvent(getByTestId('settings-notifications-toggle'), 'valueChange', true)
    await waitFor(() => expect(notificationsMock.requestPermissionsAsync).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(getByTestId('settings-notifications-toggle')).toBeEnabled())
  })

  it('registers and keeps the controls usable when the system dialog is allowed', async () => {
    const fetchSpy = globalThis.fetch as jest.Mock
    const dialog = deferPermissionRequest()
    const { getByTestId, getByText, queryByTestId } = await render(<AppShell />)
    await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())
    await waitFor(() => expect(getByTestId('notification-permission-prompt')).toBeTruthy())

    await fireEvent.press(getByTestId('notification-prompt-allow'))
    await waitFor(() => expect(notificationsMock.requestPermissionsAsync).toHaveBeenCalledTimes(1))
    notificationsMock.getPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      status: 'granted',
    })
    await act(async () => {
      dialog.dialogShownAndClosed()
    })
    await act(async () => {
      dialog.answer({ granted: true, canAskAgain: true, status: 'granted' })
    })

    await waitFor(() => expect(queryByTestId('notification-permission-prompt')).toBeNull())
    await waitFor(() => {
      const postCalls = fetchSpy.mock.calls.filter(
        ([u, init]: [string, RequestInit]) =>
          u.endsWith('/v1/app/push-tokens') && init?.method === 'POST',
      )
      expect(postCalls.length).toBeGreaterThanOrEqual(1)
    })
    await fireEvent.press(getByTestId('open-settings-button'))
    expect(getByTestId('settings-notifications-toggle')).toBeEnabled()
    expect(getByTestId('settings-kind-approval_requested')).toBeEnabled()
  })

  it('keeps the controls usable when a token rotation re-registers while a switch change is saving', async () => {
    notificationsMock.getPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      status: 'granted',
    })
    // Once armed, the next registration (the switch change) waits until released.
    const baseFetch = globalThis.fetch as jest.Mock
    let armed = false
    let held = false
    let release: () => void = () => {}
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (armed && !held && String(input).endsWith('/v1/app/push-tokens') && init?.method === 'POST') {
        held = true
        await new Promise<void>((res) => {
          release = res
        })
      }
      return baseFetch(input, init)
    }) as unknown as typeof fetch

    const { getByTestId, getByText } = await render(<AppShell />)
    await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())
    await waitFor(() =>
      expect(mockSecureStoreMap.get('loopnow_push_token_v1_user_test_1')).toBe(
        'fcm-token-initial-1234567890',
      ),
    )

    armed = true
    await fireEvent.press(getByTestId('open-settings-button'))
    await fireEvent(getByTestId('settings-kind-reply_finished'), 'valueChange', true)
    await waitFor(() => expect(held).toBe(true))
    expect(getByTestId('settings-notifications-toggle')).toBeDisabled()

    await act(async () => {
      tokenListener?.({ type: 'android', data: 'fcm-token-rotated-9876543210' })
    })
    await waitFor(() =>
      expect(mockSecureStoreMap.get('loopnow_push_token_v1_user_test_1')).toBe(
        'fcm-token-rotated-9876543210',
      ),
    )
    await act(async () => {
      release()
    })

    await waitFor(() => expect(getByTestId('settings-notifications-toggle')).toBeEnabled())
    expect(getByTestId('settings-kind-reply_finished')).toBeEnabled()
  })

  it('registers the APNs token on iOS and explains when the relay cannot send to iPhones yet', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true })
    const apnsToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'
    notificationsMock.getPermissionsAsync.mockResolvedValue({
      granted: false,
      canAskAgain: true,
      status: 'undetermined',
    })
    notificationsMock.getDevicePushTokenAsync.mockResolvedValue({ type: 'ios', data: apnsToken })
    const fetchSpy = globalThis.fetch as jest.Mock
    const answer = fetchSpy.getMockImplementation() as (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => Promise<Response>
    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/v1/app/push-tokens') && init?.method === 'POST') {
        return jsonRes(400, {
          error: { code: 'invalid_request', message: 'platform must be "android".' },
        })
      }
      return answer(input, init)
    })

    const { getByTestId, getByText, queryByTestId } = await render(<AppShell />)
    await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())
    await waitFor(() => expect(getByTestId('notification-permission-prompt')).toBeTruthy())
    expect(notificationsMock.setNotificationChannelAsync).not.toHaveBeenCalled()
    expect(notificationsMock.setNotificationCategoryAsync.mock.calls.map((call) => call[0])).toEqual([
      'approvals',
      'questions',
      'tasks',
      'replies',
    ])

    notificationsMock.getPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      status: 'granted',
    })
    await fireEvent.press(getByTestId('notification-prompt-allow'))
    await waitFor(() => expect(queryByTestId('notification-permission-prompt')).toBeNull())

    const postCalls = fetchSpy.mock.calls.filter(
      ([u, init]: [string, RequestInit]) =>
        u.endsWith('/v1/app/push-tokens') && init?.method === 'POST',
    )
    expect(postCalls).toHaveLength(1)
    const body = JSON.parse(String(postCalls[0][1].body)) as Record<string, unknown>
    expect(body).toMatchObject({ platform: 'ios', token: apnsToken })
    expect(['sandbox', 'production']).toContain(body.environment)

    await fireEvent.press(getByTestId('open-settings-button'))
    expect(getByTestId('settings-notifications-error')).toHaveTextContent(
      "The relay can't send notifications to iPhones yet. They start on their own once it is updated.",
    )
    expect(getByTestId('settings-notifications-toggle')).toBeEnabled()
  })

  it('unregisters push token and deletes FCM token BEFORE signing out of Clerk', async () => {
    notificationsMock.getPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      status: 'granted',
    })
    const events: string[] = []
    const baseFetch = globalThis.fetch as jest.Mock
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/v1/app/push-tokens') && init?.method === 'DELETE') {
        events.push('relay-delete-push-token')
      }
      return baseFetch(input, init)
    }) as unknown as typeof fetch
    notificationsMock.unregisterForNotificationsAsync.mockImplementation(async () => {
      events.push('fcm-delete-token')
    })
    mockAuthState.signOut.mockImplementation(async () => {
      events.push('clerk-sign-out')
    })

    const { getByTestId, getByText } = await render(<AppShell />)
    await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())
    await waitFor(() => {
      expect(mockSecureStoreMap.get('loopnow_push_token_v1_user_test_1')).toBe(
        'fcm-token-initial-1234567890',
      )
    })

    await fireEvent.press(getByTestId('open-settings-button'))
    await fireEvent.press(getByTestId('settings-signout-button'))

    await waitFor(() => expect(mockAuthState.signOut).toHaveBeenCalledTimes(1))
    expect(events).toEqual(['relay-delete-push-token', 'fcm-delete-token', 'clerk-sign-out'])
    expect(mockClearWebViewSessionData).toHaveBeenCalledTimes(1)
    expect(mockSecureStoreMap.has('loopnow_push_token_v1_user_test_1')).toBe(false)
  })

  describe('deleting the account', () => {
    // Confirms both questions the way the person would: the destructive button each time.
    function confirmEveryAlert() {
      return jest.spyOn(Alert, 'alert').mockImplementation((_title, _body, buttons?: AlertButton[]) => {
        buttons?.find((button) => button.style === 'destructive')?.onPress?.()
      })
    }

    function recordRelayCalls(accountAnswer: () => Response) {
      const calls: string[] = []
      const baseFetch = globalThis.fetch as jest.Mock
      globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        const method = init?.method ?? 'GET'
        calls.push(`${method} ${url.pathname}`)
        if (url.pathname === '/v1/app/account' && method === 'DELETE') return accountAnswer()
        return baseFetch(input, init)
      }) as unknown as typeof fetch
      return calls
    }

    beforeEach(() => {
      notificationsMock.getPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: true, status: 'granted' })
    })

    it('deletes the relay account, then the Clerk user, then signs out without another relay call', async () => {
      const events: string[] = []
      const calls = recordRelayCalls(() => {
        events.push('relay-delete-account')
        return new Response(null, { status: 204 })
      })
      mockUserState.user.delete.mockImplementation(async () => {
        events.push('clerk-delete-user')
      })
      notificationsMock.unregisterForNotificationsAsync.mockImplementation(async () => {
        events.push('fcm-delete-token')
      })
      mockAuthState.signOut.mockImplementation(async () => {
        events.push('clerk-sign-out')
      })
      confirmEveryAlert()

      const { getByTestId, getByText } = await render(<AppShell />)
      await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())
      await waitFor(() => {
        expect(mockSecureStoreMap.get('loopnow_push_token_v1_user_test_1')).toBe('fcm-token-initial-1234567890')
      })

      await fireEvent.press(getByTestId('open-settings-button'))
      await fireEvent.press(getByTestId('settings-delete-account-button'))

      await waitFor(() => expect(mockAuthState.signOut).toHaveBeenCalledTimes(1))
      expect(events).toEqual(['relay-delete-account', 'clerk-delete-user', 'fcm-delete-token', 'clerk-sign-out'])
      expect(mockAuthState.getToken).toHaveBeenCalledWith({ skipCache: true })
      // Nothing reaches the relay after the account is gone: no push-token DELETE or new registration.
      const afterDelete = calls.slice(calls.indexOf('DELETE /v1/app/account') + 1)
      expect(afterDelete).toEqual([])
      expect(mockClearWebViewSessionData).toHaveBeenCalledTimes(1)
      expect(mockSecureStoreMap.has('loopnow_push_token_v1_user_test_1')).toBe(false)
    })

    it('keeps the Clerk user and stays signed in when the relay could not delete the account', async () => {
      recordRelayCalls(() =>
        jsonRes(503, { error: { code: 'not_configured', message: 'The relay cannot release computers right now.' } }),
      )
      confirmEveryAlert()

      const { getByTestId, getByText } = await render(<AppShell />)
      await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())
      await fireEvent.press(getByTestId('open-settings-button'))
      await fireEvent.press(getByTestId('settings-delete-account-button'))

      await waitFor(() => expect(getByTestId('settings-delete-account-error')).toBeTruthy())
      expect(getByText(enUS.settings.deleteAccountFailed)).toBeTruthy()
      expect(mockUserState.user.delete).not.toHaveBeenCalled()
      expect(mockAuthState.signOut).not.toHaveBeenCalled()
      expect(getByText(enUS.settings.deleteAccount)).toBeTruthy()
    })

    it('stays signed in and says so when Clerk could not delete the user after the relay did', async () => {
      const calls = recordRelayCalls(() => new Response(null, { status: 204 }))
      mockUserState.user.delete.mockRejectedValue(new Error('forbidden'))
      confirmEveryAlert()
      let appStateListener: ((state: AppStateStatus) => void) | null = null
      jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
        appStateListener = listener as (state: AppStateStatus) => void
        return { remove: jest.fn() }
      })

      const { getByTestId, getByText } = await render(<AppShell />)
      await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())
      await fireEvent.press(getByTestId('open-settings-button'))
      await fireEvent.press(getByTestId('settings-delete-account-button'))

      await waitFor(() => expect(getByText(enUS.settings.deleteAccountFailedClerk)).toBeTruthy())
      expect(mockAuthState.signOut).not.toHaveBeenCalled()

      // The relay account is gone: coming back to the app does not call the relay with this session.
      const before = calls.length
      await act(async () => {
        appStateListener?.('background')
        appStateListener?.('active')
      })
      expect(calls.slice(before)).toEqual([])

      // Trying again finishes it: the relay answers 204 again, then the Clerk user goes.
      mockUserState.user.delete.mockResolvedValue(undefined)
      await fireEvent.press(getByTestId('settings-delete-account-button'))
      await waitFor(() => expect(mockAuthState.signOut).toHaveBeenCalledTimes(1))
      expect(calls.slice(before)).toEqual(['DELETE /v1/app/account'])
    })
  })

  it('routes a cold-start (killed app) notification tap directly to the paired computer path', async () => {
    mockSecureStoreMap.set(
      'loopnow_paired_hosts_v1_user_test_1',
      JSON.stringify({
        'host-1': { hostname: 'studio.loop-now.app', pairedAt: '2026-11-30T00:00:00.000Z' },
      }),
    )
    notificationsMock.getLastNotificationResponse.mockReturnValue({
      actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
      notification: makeNotification({
        eventId: 'evt-cold-1',
        kind: 'task_blocked',
        path: '/p/loop-now/tasks/t42?record=n8',
      }),
    })

    const { getByTestId } = await render(<AppShell />)
    await waitFor(() =>
      expect(
        getByTestId('mock-webview-https://studio.loop-now.app/p/loop-now/tasks/t42?record=n8'),
      ).toBeTruthy(),
    )
    expect(notificationsMock.clearLastNotificationResponse).toHaveBeenCalled()
  })

  it('routes a background notification tap for an unpaired computer through /v1/app/open then to the path', async () => {
    const { getByTestId, getByText } = await render(<AppShell />)
    await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())

    await act(async () => {
      responseListener?.({
        actionIdentifier: Notifications.DEFAULT_ACTION_IDENTIFIER,
        notification: makeNotification({
          eventId: 'evt-bg-1',
          kind: 'approval_requested',
          path: '/p/loop-now/agents/a1/chat#run-99',
        }),
      })
    })

    await waitFor(() =>
      expect(getByTestId('mock-webview-https://studio.loop-now.app/pair#tap-code')).toBeTruthy(),
    )
    const pairWebView = mockWebViewInstances[mockWebViewInstances.length - 1]
    await act(async () => {
      pairWebView?.onMessage?.({ nativeEvent: { data: '{"type":"authenticated"}' } })
    })
    await waitFor(() =>
      expect(
        getByTestId('mock-webview-https://studio.loop-now.app/p/loop-now/agents/a1/chat#run-99'),
      ).toBeTruthy(),
    )
  })

  it('shows an in-app banner for foreground notifications and opens the target path when tapped', async () => {
    mockSecureStoreMap.set(
      'loopnow_paired_hosts_v1_user_test_1',
      JSON.stringify({
        'host-1': { hostname: 'studio.loop-now.app', pairedAt: '2026-11-30T00:00:00.000Z' },
      }),
    )

    const { getByTestId, getByText, queryByTestId } = await render(<AppShell />)
    await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())

    await act(async () => {
      receivedListener?.(
        makeNotification({
          eventId: 'evt-fg-1',
          kind: 'question_asked',
          path: '/p/loop-now/agents/a2/chat',
          title: 'loop-now-web has a question',
          body: 'loop-now · Studio Mac',
        }),
      )
    })

    expect(getByTestId('foreground-notification-banner')).toBeTruthy()
    expect(getByText('loop-now-web has a question')).toBeTruthy()

    await fireEvent.press(getByTestId('foreground-notification-open'))
    expect(queryByTestId('foreground-notification-banner')).toBeNull()
    await waitFor(() =>
      expect(
        getByTestId('mock-webview-https://studio.loop-now.app/p/loop-now/agents/a2/chat'),
      ).toBeTruthy(),
    )
  })
})
