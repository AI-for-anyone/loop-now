import { fireEvent, render, waitFor } from '@testing-library/react-native'
import { SignInScreen } from './SignInScreen'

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

jest.mock('@clerk/expo', () => ({
  useSignIn: () => ({ signIn: mockSignIn, fetchStatus: 'idle' }),
  useSignUp: () => ({ signUp: mockSignUp, fetchStatus: 'idle' }),
}))

describe('SignInScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockSignIn.status = 'needs_identifier'
    mockSignIn.emailCode.sendCode.mockResolvedValue({ error: null })
    mockSignIn.emailCode.verifyCode.mockImplementation(async () => {
      mockSignIn.status = 'complete'
      return { error: null }
    })
    mockSignIn.finalize.mockResolvedValue({ error: null })
    mockSignIn.reset.mockResolvedValue({ error: null })
    mockSignUp.reset.mockResolvedValue({ error: null })
  })

  it('sends an email verification code and finalizes sign-in', async () => {
    const { getByTestId } = await render(<SignInScreen />)

    await fireEvent.changeText(getByTestId('signin-email-input'), 'alex+clerk_test@example.com')
    await fireEvent.press(getByTestId('signin-continue-button'))

    await waitFor(() => expect(getByTestId('signin-code-input')).toBeTruthy())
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
})
