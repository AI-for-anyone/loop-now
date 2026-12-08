import { Keyboard, Linking, Platform, StyleSheet } from 'react-native'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import * as WebBrowser from 'expo-web-browser'
import { resetHandledSsoInitialUrlsForTest, SignInScreen } from './SignInScreen'

const mockSignIn = {
  status: 'needs_identifier' as string,
  emailCode: {
    sendCode: jest.fn(),
    verifyCode: jest.fn(),
  },
  mfa: {
    sendEmailCode: jest.fn(),
    verifyEmailCode: jest.fn(),
  },
  finalize: jest.fn(),
  reset: jest.fn(),
}

const mockSignUp = {
  status: 'missing_requirements' as string,
  create: jest.fn(),
  verifications: {
    sendEmailCode: jest.fn(),
    verifyEmailCode: jest.fn(),
  },
  finalize: jest.fn(),
  reset: jest.fn(),
}

const mockStartSSOFlow = jest.fn()
const mockSetActive = jest.fn()
const mockClerk = {
  // The instance settings Clerk loaded at start; tests that need Apple set them.
  __internal_environment: null as null | { userSettings: { authenticatableSocialStrategies: string[] } },
  client: {
    signIn: {
      id: null as string | null,
      status: 'needs_identifier' as string,
      createdSessionId: null as string | null,
      firstFactorVerification: { status: 'unverified' as string, error: null as unknown },
      reload: jest.fn(),
    },
    signUp: {
      status: 'missing_requirements' as string,
      createdSessionId: null as string | null,
      verifications: { externalAccount: { status: 'unverified' as string, error: null as unknown } },
      create: jest.fn(),
    },
  },
  setActive: mockSetActive,
}

jest.mock('@clerk/expo', () => ({
  useSignIn: () => ({ signIn: mockSignIn, fetchStatus: 'idle' }),
  useSignUp: () => ({ signUp: mockSignUp, fetchStatus: 'idle' }),
  useSSO: () => ({ startSSOFlow: mockStartSSOFlow }),
  useClerk: () => mockClerk,
}))

describe('SignInScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    resetHandledSsoInitialUrlsForTest()
    mockSignIn.status = 'needs_identifier'
    mockSignIn.emailCode.sendCode.mockResolvedValue({ error: null })
    mockSignIn.emailCode.verifyCode.mockImplementation(async () => {
      mockSignIn.status = 'complete'
      return { error: null }
    })
    mockSignIn.finalize.mockResolvedValue({ error: null })
    mockSignIn.reset.mockResolvedValue({ error: null })
    mockSignUp.reset.mockResolvedValue({ error: null })
    mockSetActive.mockResolvedValue(undefined)
    mockClerk.client.signIn.id = null
    mockClerk.client.signIn.createdSessionId = null
    mockClerk.client.signIn.firstFactorVerification = { status: 'unverified', error: null }
    mockClerk.client.signUp.createdSessionId = null
    mockClerk.__internal_environment = null
    mockStartSSOFlow.mockResolvedValue({
      createdSessionId: 'sess_default',
      authSessionResult: { type: 'success', url: 'loopnow://sso-callback?rotating_token_nonce=n1' },
      setActive: mockSetActive,
    })
    jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('renders Google and GitHub buttons above the divider and email form', async () => {
    const { getByTestId, getByText } = await render(<SignInScreen />)

    expect(getByTestId('signin-oauth-google-button')).toBeTruthy()
    expect(getByTestId('signin-oauth-github-button')).toBeTruthy()
    expect(getByTestId('signin-oauth-divider')).toBeTruthy()
    expect(getByText('Continue with Google')).toBeTruthy()
    expect(getByText('Continue with GitHub')).toBeTruthy()
    expect(getByText('or')).toBeTruthy()
    expect(getByTestId('signin-email-input')).toBeTruthy()
  })

  it('starts oauth_google with the loopnow scheme redirect URL and activates the created session', async () => {
    mockStartSSOFlow.mockResolvedValueOnce({
      createdSessionId: 'sess_google_1',
      authSessionResult: {
        type: 'success',
        url: 'loopnow://sso-callback?rotating_token_nonce=g_nonce',
      },
      setActive: mockSetActive,
    })

    const { getByTestId, queryByTestId } = await render(<SignInScreen />)
    await fireEvent.press(getByTestId('signin-oauth-google-button'))

    await waitFor(() => expect(mockSetActive).toHaveBeenCalledWith({ session: 'sess_google_1' }))
    expect(mockStartSSOFlow).toHaveBeenCalledWith({
      strategy: 'oauth_google',
      redirectUrl: 'loopnow://sso-callback',
    })
    expect(queryByTestId('signin-error-banner')).toBeNull()
  })

  it('starts oauth_github with the loopnow scheme redirect URL and activates the created session', async () => {
    mockStartSSOFlow.mockResolvedValueOnce({
      createdSessionId: 'sess_github_1',
      authSessionResult: {
        type: 'success',
        url: 'loopnow://sso-callback?rotating_token_nonce=gh_nonce',
      },
      setActive: mockSetActive,
    })

    const { getByTestId, queryByTestId } = await render(<SignInScreen />)
    await fireEvent.press(getByTestId('signin-oauth-github-button'))

    await waitFor(() => expect(mockSetActive).toHaveBeenCalledWith({ session: 'sess_github_1' }))
    expect(mockStartSSOFlow).toHaveBeenCalledWith({
      strategy: 'oauth_github',
      redirectUrl: 'loopnow://sso-callback',
    })
    expect(queryByTestId('signin-error-banner')).toBeNull()
  })

  it('returns to the sign-in screen quietly when the browser OAuth session is cancelled or dismissed', async () => {
    mockStartSSOFlow.mockResolvedValueOnce({
      createdSessionId: null,
      authSessionResult: { type: 'cancel' },
      setActive: mockSetActive,
    })

    const { getByTestId, queryByTestId } = await render(<SignInScreen />)
    await fireEvent.press(getByTestId('signin-oauth-google-button'))

    await waitFor(() => expect(mockStartSSOFlow).toHaveBeenCalledTimes(1))
    expect(mockSetActive).not.toHaveBeenCalled()
    expect(queryByTestId('signin-error-banner')).toBeNull()

    mockStartSSOFlow.mockResolvedValueOnce({
      createdSessionId: null,
      authSessionResult: { type: 'dismiss' },
      setActive: mockSetActive,
    })

    await fireEvent.press(getByTestId('signin-oauth-github-button'))
    await waitFor(() => expect(mockStartSSOFlow).toHaveBeenCalledTimes(2))
    expect(mockSetActive).not.toHaveBeenCalled()
    expect(queryByTestId('signin-error-banner')).toBeNull()
  })

  it('shows a readable message when Clerk throws an OAuth error', async () => {
    mockStartSSOFlow.mockRejectedValueOnce({
      errors: [{ code: 'form_identifier_exists', longMessage: 'That email is already taken.' }],
    })

    const { getByTestId, getByText } = await render(<SignInScreen />)
    await fireEvent.press(getByTestId('signin-oauth-github-button'))

    await waitFor(() => expect(getByTestId('signin-error-banner')).toBeTruthy())
    expect(getByText(/An account with this email already exists/)).toBeTruthy()
    expect(mockSetActive).not.toHaveBeenCalled()
  })

  it('handles an invalid loopnow://sso-callback intent with a readable error and no crash', async () => {
    let urlListener: ((event: { url: string }) => void) | null = null
    jest.spyOn(Linking, 'addEventListener').mockImplementation((_type, handler) => {
      urlListener = handler as (event: { url: string }) => void
      return { remove: jest.fn() } as unknown as ReturnType<typeof Linking.addEventListener>
    })

    const { getByTestId, getByText } = await render(<SignInScreen />)

    await act(async () => {
      urlListener?.({ url: 'loopnow://sso-callback?error=invalid_request' })
    })

    await waitFor(() => expect(getByTestId('signin-error-banner')).toBeTruthy())
    expect(getByText(/Could not finish sign-in from the browser callback/)).toBeTruthy()
  })

  it('handles a cold-launched invalid loopnow://sso-callback initial URL with a readable error', async () => {
    jest
      .spyOn(Linking, 'getInitialURL')
      .mockResolvedValue('loopnow://sso-callback?rotating_token_nonce=stale')

    const { getByTestId, getByText } = await render(<SignInScreen />)

    await waitFor(() => expect(getByTestId('signin-error-banner')).toBeTruthy())
    expect(getByText(/Could not finish sign-in from the browser callback/)).toBeTruthy()
  })

  it('does not double-handle a callback intent while startSSOFlow is already in flight', async () => {
    let urlListener: ((event: { url: string }) => void) | null = null
    jest.spyOn(Linking, 'addEventListener').mockImplementation((_type, handler) => {
      urlListener = handler as (event: { url: string }) => void
      return { remove: jest.fn() } as unknown as ReturnType<typeof Linking.addEventListener>
    })

    let resolveFlow: ((value: unknown) => void) | null = null
    mockStartSSOFlow.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFlow = resolve
        }),
    )

    const { getByTestId, queryByTestId } = await render(<SignInScreen />)
    await fireEvent.press(getByTestId('signin-oauth-google-button'))

    await act(async () => {
      urlListener?.({ url: 'loopnow://sso-callback?rotating_token_nonce=in_flight_nonce' })
    })
    expect(queryByTestId('signin-error-banner')).toBeNull()

    await act(async () => {
      resolveFlow?.({
        createdSessionId: 'sess_google_inflight',
        authSessionResult: {
          type: 'success',
          url: 'loopnow://sso-callback?rotating_token_nonce=in_flight_nonce',
        },
        setActive: mockSetActive,
      })
    })

    await waitFor(() => expect(mockSetActive).toHaveBeenCalledWith({ session: 'sess_google_inflight' }))
    expect(queryByTestId('signin-error-banner')).toBeNull()
  })

  it('sends an email verification code and finalizes sign-in', async () => {
    const { getByTestId, queryByTestId } = await render(<SignInScreen />)

    await fireEvent.changeText(getByTestId('signin-email-input'), 'alex+clerk_test@example.com')
    await fireEvent.press(getByTestId('signin-continue-button'))

    await waitFor(() => expect(getByTestId('signin-code-input')).toBeTruthy())
    expect(queryByTestId('signin-oauth-google-button')).toBeNull()
    expect(queryByTestId('signin-oauth-github-button')).toBeNull()
    expect(mockSignIn.emailCode.sendCode).toHaveBeenCalledWith({
      emailAddress: 'alex+clerk_test@example.com',
    })

    await fireEvent.changeText(getByTestId('signin-code-input'), '424242')
    await fireEvent.press(getByTestId('signin-verify-button'))

    await waitFor(() => expect(mockSignIn.finalize).toHaveBeenCalledTimes(1))
    expect(mockSignIn.emailCode.verifyCode).toHaveBeenCalledWith({ code: '424242' })
  })

  it('surfaces a clear message when Clerk Native API is disabled', async () => {
    mockSignIn.emailCode.sendCode.mockResolvedValueOnce({
      error: { code: 'native_api_disabled', message: 'The Native API is disabled for this instance.' },
    })

    const { getByTestId, getByText } = await render(<SignInScreen />)
    await fireEvent.changeText(getByTestId('signin-email-input'), 'alex@example.com')
    await fireEvent.press(getByTestId('signin-continue-button'))

    await waitFor(() => expect(getByTestId('signin-error-banner')).toBeTruthy())
    expect(getByText(/Native sign-in is disabled/)).toBeTruthy()
  })

  it('adds bottom keyboard padding on Android edge-to-edge screens when the software keyboard opens', async () => {
    const originalOs = Platform.OS
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true })
    const listeners = new Map<string, (event: unknown) => void>()
    const addListenerSpy = jest
      .spyOn(Keyboard, 'addListener')
      .mockImplementation((eventName, callback) => {
        listeners.set(eventName, callback as (event: unknown) => void)
        return { remove: jest.fn() } as unknown as ReturnType<typeof Keyboard.addListener>
      })

    try {
      const { getByTestId } = await render(<SignInScreen />)
      const container = getByTestId('signin-keyboard-avoiding')

      await fireEvent(container, 'layout', {
        persist: jest.fn(),
        nativeEvent: { layout: { x: 0, y: 0, width: 412, height: 915 } },
      })

      await act(async () => {
        listeners.get('keyboardDidShow')?.({
          duration: 0,
          easing: 'keyboard',
          endCoordinates: { screenX: 0, screenY: 575, width: 412, height: 340 },
        })
      })

      await waitFor(() => {
        const flat = StyleSheet.flatten(getByTestId('signin-keyboard-avoiding').props.style)
        expect(flat.paddingBottom).toBe(340)
      })
    } finally {
      addListenerSpy.mockRestore()
      Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true })
    }
  })

  describe('Sign in with Apple', () => {
    it('is hidden while the instance settings are unknown', async () => {
      const { queryByTestId } = await render(<SignInScreen />)
      expect(queryByTestId('signin-oauth-apple-button')).toBeNull()
    })

    it('is hidden while Apple is off on the instance', async () => {
      mockClerk.__internal_environment = {
        userSettings: { authenticatableSocialStrategies: ['oauth_google', 'oauth_github'] },
      }
      const { getByTestId, queryByTestId } = await render(<SignInScreen />)
      expect(queryByTestId('signin-oauth-apple-button')).toBeNull()
      expect(getByTestId('signin-oauth-github-button')).toBeTruthy()
    })

    it('shows next to Google and GitHub when Apple is on and starts oauth_apple', async () => {
      mockClerk.__internal_environment = {
        userSettings: { authenticatableSocialStrategies: ['oauth_google', 'oauth_github', 'oauth_apple'] },
      }
      mockStartSSOFlow.mockResolvedValueOnce({
        createdSessionId: 'sess_apple_1',
        authSessionResult: { type: 'success', url: 'loopnow://sso-callback?rotating_token_nonce=a_nonce' },
        setActive: mockSetActive,
      })

      const { getByTestId, getByText } = await render(<SignInScreen />)
      expect(getByText('Continue with Apple')).toBeTruthy()
      await fireEvent.press(getByTestId('signin-oauth-apple-button'))

      await waitFor(() => expect(mockSetActive).toHaveBeenCalledWith({ session: 'sess_apple_1' }))
      expect(mockStartSSOFlow).toHaveBeenCalledWith({
        strategy: 'oauth_apple',
        redirectUrl: 'loopnow://sso-callback',
      })
    })
  })

  describe('Look around first', () => {
    it('opens the hosted demo in the in-app browser view', async () => {
      const { getByTestId, getByText } = await render(<SignInScreen />)
      expect(getByText('Look around first')).toBeTruthy()

      await fireEvent.press(getByTestId('signin-look-around-button'))

      await waitFor(() => expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith('https://loop-now.app/demo/'))
    })

    it('falls back to the system browser, then says where the demo is', async () => {
      jest.mocked(WebBrowser.openBrowserAsync).mockRejectedValueOnce(new Error('no browser view'))
      const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValueOnce(undefined)
      const { getByTestId, queryByTestId } = await render(<SignInScreen />)

      await fireEvent.press(getByTestId('signin-look-around-button'))
      await waitFor(() => expect(openURL).toHaveBeenCalledWith('https://loop-now.app/demo/'))
      expect(queryByTestId('signin-error-banner')).toBeNull()

      jest.mocked(WebBrowser.openBrowserAsync).mockRejectedValueOnce(new Error('no browser view'))
      openURL.mockRejectedValueOnce(new Error('no browser'))
      await fireEvent.press(getByTestId('signin-look-around-button'))
      await waitFor(() => expect(getByTestId('signin-error-banner')).toBeTruthy())
    })

    it('is not offered on the code step', async () => {
      const { getByTestId, queryByTestId } = await render(<SignInScreen />)
      await fireEvent.changeText(getByTestId('signin-email-input'), 'alex@example.com')
      await fireEvent.press(getByTestId('signin-continue-button'))
      await waitFor(() => expect(getByTestId('signin-code-input')).toBeTruthy())
      expect(queryByTestId('signin-look-around-button')).toBeNull()
    })
  })

  it('says the account was deleted after deleting it in Settings', async () => {
    const { getByTestId, getByText } = await render(<SignInScreen accountDeleted />)
    expect(getByTestId('account-deleted-notice')).toBeTruthy()
    expect(getByText('Your Loop Now account was deleted.')).toBeTruthy()
  })
})
