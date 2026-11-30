import { AppState, type AppStateStatus } from 'react-native'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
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

jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>()
  return {
    getItemAsync: jest.fn(async (key: string) => store.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => {
      store.set(key, value)
    }),
    deleteItemAsync: jest.fn(async (key: string) => {
      store.delete(key)
    }),
  }
})

jest.mock('expo-device', () => ({
  modelName: 'Pixel 9',
}))

const mockClearWebViewSessionData = jest.fn(async () => {})
jest.mock('../webview/webViewSession', () => ({
  clearWebViewSessionData: () => mockClearWebViewSessionData(),
}))

jest.mock('react-native-webview', () => {
  const React = jest.requireActual('react') as typeof import('react')
  const { View } = jest.requireActual('react-native') as typeof import('react-native')
  const MockWebView = React.forwardRef(function MockWebView(_props: unknown, _ref: React.Ref<unknown>) {
    return React.createElement(View, { testID: 'mock-webview' })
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

describe('AppShell', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    jest.clearAllMocks()
    mockAuthState.isLoaded = true
    mockAuthState.isSignedIn = true
    mockAuthState.userId = 'user_test_1'
    mockAuthState.getToken.mockResolvedValue('clerk-tok')
    mockAuthState.signOut.mockResolvedValue(undefined)
    globalThis.fetch = jest.fn(async () =>
      new Response(JSON.stringify({ hosts: [HOST] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as unknown as typeof fetch
  })

  afterEach(() => {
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

  it('navigates to Settings and clears paired state + signs out via Clerk', async () => {
    const SecureStore = jest.requireMock('expo-secure-store') as {
      deleteItemAsync: jest.Mock
    }

    const { getByTestId, getByText } = await render(<AppShell />)
    await waitFor(() => expect(getByText('Studio Mac')).toBeTruthy())

    await fireEvent.press(getByTestId('open-settings-button'))
    expect(getByTestId('settings-signout-button')).toBeTruthy()

    await fireEvent.press(getByTestId('settings-signout-button'))
    await waitFor(() => expect(mockAuthState.signOut).toHaveBeenCalledTimes(1))
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('loopnow_paired_hosts_v1_user_test_1')
    expect(mockClearWebViewSessionData).toHaveBeenCalledTimes(1)
  })
})
