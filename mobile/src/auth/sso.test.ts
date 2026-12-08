import { enUS } from '../i18n/en-US'
import { zhCN } from '../i18n/zh-CN'
import {
  completeStandaloneSsoCallback,
  describeClerkError,
  finalizeSsoFlowResult,
  getAppScheme,
  getSsoRedirectUrl,
  isOAuthStrategyEnabled,
  parseSsoCallbackUrl,
} from './sso'

describe('sso helpers', () => {
  describe('isOAuthStrategyEnabled', () => {
    it('is unknown until Clerk loaded its instance settings', () => {
      expect(isOAuthStrategyEnabled(null, 'oauth_apple')).toBeNull()
      expect(isOAuthStrategyEnabled({}, 'oauth_apple')).toBeNull()
      expect(isOAuthStrategyEnabled({ __internal_environment: null }, 'oauth_apple')).toBeNull()
    })

    it('reads the providers people can sign in with', () => {
      const clerk = {
        __internal_environment: {
          userSettings: { authenticatableSocialStrategies: ['oauth_google', 'oauth_apple'] },
        },
      }
      expect(isOAuthStrategyEnabled(clerk, 'oauth_apple')).toBe(true)
      expect(isOAuthStrategyEnabled(clerk, 'oauth_github')).toBe(false)
    })

    it('falls back to the social settings', () => {
      const settings = (apple: { enabled?: boolean; authenticatable?: boolean } | undefined) => ({
        __internal_environment: { userSettings: { social: { oauth_apple: apple } } },
      })
      expect(isOAuthStrategyEnabled(settings({ enabled: true, authenticatable: true }), 'oauth_apple')).toBe(true)
      expect(isOAuthStrategyEnabled(settings({ enabled: true, authenticatable: false }), 'oauth_apple')).toBe(false)
      expect(isOAuthStrategyEnabled(settings({ enabled: false }), 'oauth_apple')).toBe(false)
      expect(isOAuthStrategyEnabled(settings(undefined), 'oauth_apple')).toBe(false)
    })

    it('is unknown when reading the settings throws', () => {
      const clerk = {
        get __internal_environment(): never {
          throw new Error('not loaded')
        },
      }
      expect(isOAuthStrategyEnabled(clerk, 'oauth_apple')).toBeNull()
    })
  })

  describe('getAppScheme / getSsoRedirectUrl', () => {
    it('builds the redirect URL using the app custom scheme', () => {
      expect(getAppScheme()).toBe('loopnow')
      expect(getSsoRedirectUrl()).toBe('loopnow://sso-callback')
      expect(getSsoRedirectUrl('customapp')).toBe('customapp://sso-callback')
    })
  })

  describe('parseSsoCallbackUrl', () => {
    it('parses double-slash and triple-slash callback URLs with rotating_token_nonce', () => {
      expect(parseSsoCallbackUrl('loopnow://sso-callback?rotating_token_nonce=nonce_123')).toEqual({
        url: 'loopnow://sso-callback?rotating_token_nonce=nonce_123',
        rotatingTokenNonce: 'nonce_123',
        error: null,
        errorDescription: null,
      })

      expect(parseSsoCallbackUrl('loopnow:///sso-callback?rotating_token_nonce=nonce_456')).toEqual({
        url: 'loopnow:///sso-callback?rotating_token_nonce=nonce_456',
        rotatingTokenNonce: 'nonce_456',
        error: null,
        errorDescription: null,
      })
    })

    it('extracts OAuth error parameters without throwing', () => {
      expect(
        parseSsoCallbackUrl(
          'loopnow://sso-callback?error=invalid_request&error_description=Redirect+mismatch',
        ),
      ).toEqual({
        url: 'loopnow://sso-callback?error=invalid_request&error_description=Redirect+mismatch',
        rotatingTokenNonce: null,
        error: 'invalid_request',
        errorDescription: 'Redirect mismatch',
      })
    })

    it('returns null for unrelated URLs or malformed input', () => {
      expect(parseSsoCallbackUrl(null)).toBeNull()
      expect(parseSsoCallbackUrl('')).toBeNull()
      expect(parseSsoCallbackUrl('not a url')).toBeNull()
      expect(parseSsoCallbackUrl('https://loop-now.app/sso-callback')).toBeNull()
      expect(parseSsoCallbackUrl('loopnow://other-route?rotating_token_nonce=abc')).toBeNull()
    })
  })

  describe('describeClerkError', () => {
    it('maps native API disabled, account conflict, and disabled strategy errors cleanly', () => {
      expect(
        describeClerkError(
          { code: 'native_api_disabled', message: 'The Native API is disabled.' },
          enUS,
        ),
      ).toBe(enUS.signIn.nativeApiDisabled)

      expect(
        describeClerkError(
          {
            errors: [
              { code: 'form_identifier_exists', longMessage: 'That email address is taken.' },
            ],
          },
          enUS,
        ),
      ).toBe(enUS.signIn.ssoAccountExists)

      expect(
        describeClerkError({ code: 'external_account_exists' }, zhCN),
      ).toBe(zhCN.signIn.ssoAccountExists)

      expect(
        describeClerkError({ code: 'strategy_for_user_invalid' }, enUS),
      ).toBe(enUS.signIn.ssoNotEnabled)
    })

    it('falls back to Clerk longMessage/message or generic error', () => {
      expect(
        describeClerkError(
          { errors: [{ longMessage: 'Verification expired. Start again.' }] },
          enUS,
        ),
      ).toBe('Verification expired. Start again.')

      expect(describeClerkError({}, enUS)).toBe(enUS.signIn.genericError)
    })
  })

  describe('finalizeSsoFlowResult', () => {
    it('activates the created session when SSO succeeds', async () => {
      const setActive = jest.fn(async () => {})
      const outcome = await finalizeSsoFlowResult(
        {
          createdSessionId: 'sess_oauth_1',
          authSessionResult: {
            type: 'success',
            url: 'loopnow://sso-callback?rotating_token_nonce=abc',
          },
          setActive,
        },
        enUS,
      )

      expect(setActive).toHaveBeenCalledWith({ session: 'sess_oauth_1' })
      expect(outcome).toEqual({ status: 'signed_in', sessionId: 'sess_oauth_1' })
    })

    it('returns cancelled quietly when the browser session is cancelled or dismissed', async () => {
      const setActive = jest.fn(async () => {})

      expect(
        await finalizeSsoFlowResult(
          {
            createdSessionId: null,
            authSessionResult: { type: 'cancel' },
            setActive,
          },
          enUS,
        ),
      ).toEqual({ status: 'cancelled' })

      expect(
        await finalizeSsoFlowResult(
          {
            createdSessionId: null,
            authSessionResult: { type: 'dismiss' },
            setActive,
          },
          enUS,
        ),
      ).toEqual({ status: 'cancelled' })

      expect(setActive).not.toHaveBeenCalled()
    })

    it('returns a readable error when Clerk reports a verification or sign-up error', async () => {
      const outcome = await finalizeSsoFlowResult(
        {
          createdSessionId: null,
          authSessionResult: {
            type: 'success',
            url: 'loopnow://sso-callback?rotating_token_nonce=abc',
          },
          signIn: {
            status: 'needs_identifier',
            firstFactorVerification: {
              status: 'failed',
              error: { code: 'oauth_access_denied', longMessage: 'Access denied by Google.' },
            },
          },
        },
        enUS,
      )

      expect(outcome).toEqual({ status: 'error', message: 'Access denied by Google.' })
    })

    it('returns an invalid-callback error when callback lacks rotating_token_nonce and creates no session', async () => {
      const outcome = await finalizeSsoFlowResult(
        {
          createdSessionId: null,
          authSessionResult: {
            type: 'success',
            url: 'loopnow://sso-callback',
          },
        },
        enUS,
      )

      expect(outcome).toEqual({ status: 'error', message: enUS.signIn.ssoCallbackInvalid })
    })

    it('surfaces an error when activating the session fails', async () => {
      const setActive = jest.fn(async () => {
        throw { message: 'Session activation failed.' }
      })
      const outcome = await finalizeSsoFlowResult(
        {
          createdSessionId: 'sess_bad',
          authSessionResult: {
            type: 'success',
            url: 'loopnow://sso-callback?rotating_token_nonce=abc',
          },
          setActive,
        },
        enUS,
      )

      expect(outcome).toEqual({ status: 'error', message: 'Session activation failed.' })
    })
  })

  describe('completeStandaloneSsoCallback', () => {
    it('ignores URLs that are not the SSO callback', async () => {
      const outcome = await completeStandaloneSsoCallback({
        url: 'loopnow://computers',
        clerk: null,
        t: enUS,
      })
      expect(outcome).toEqual({ status: 'ignored' })
    })

    it('returns a readable error for crafted or invalid callback URLs without crashing', async () => {
      expect(
        await completeStandaloneSsoCallback({
          url: 'loopnow://sso-callback?error=access_denied&error_description=User+denied+access',
          clerk: null,
          t: enUS,
        }),
      ).toEqual({ status: 'error', message: 'User denied access' })

      expect(
        await completeStandaloneSsoCallback({
          url: 'loopnow://sso-callback?error=invalid_request',
          clerk: null,
          t: enUS,
        }),
      ).toEqual({ status: 'error', message: enUS.signIn.ssoCallbackInvalid })

      expect(
        await completeStandaloneSsoCallback({
          url: 'loopnow://sso-callback',
          clerk: null,
          t: enUS,
        }),
      ).toEqual({ status: 'error', message: enUS.signIn.ssoCallbackInvalid })

      expect(
        await completeStandaloneSsoCallback({
          url: 'loopnow://sso-callback?rotating_token_nonce=bogus',
          clerk: { client: { signIn: { id: null, reload: jest.fn() } } },
          t: enUS,
        }),
      ).toEqual({ status: 'error', message: enUS.signIn.ssoCallbackInvalid })
    })

    it('reloads an active sign-in, transfers new OAuth users to sign-up, and activates the session', async () => {
      const setActive = jest.fn(async () => {})
      const signUp = {
        status: 'missing_requirements',
        createdSessionId: null as string | null,
        create: jest.fn(async () => {
          signUp.status = 'complete'
          signUp.createdSessionId = 'sess_new_user'
        }),
      }
      const signIn = {
        id: 'sia_123',
        status: 'needs_identifier',
        createdSessionId: null as string | null,
        firstFactorVerification: { status: 'unverified' as string, error: null },
        reload: jest.fn(async () => {
          signIn.firstFactorVerification = { status: 'transferable', error: null }
        }),
      }

      const outcome = await completeStandaloneSsoCallback({
        url: 'loopnow://sso-callback?rotating_token_nonce=valid_nonce',
        clerk: { client: { signIn, signUp }, setActive },
        t: enUS,
      })

      expect(signIn.reload).toHaveBeenCalledWith({ rotatingTokenNonce: 'valid_nonce' })
      expect(signUp.create).toHaveBeenCalledWith({ transfer: true })
      expect(setActive).toHaveBeenCalledWith({ session: 'sess_new_user' })
      expect(outcome).toEqual({ status: 'signed_in', sessionId: 'sess_new_user' })
    })

    it('returns a readable Clerk error if reloading with an invalid nonce throws', async () => {
      const signIn = {
        id: 'sia_123',
        reload: jest.fn(async () => {
          throw {
            errors: [{ code: 'invalid_nonce', longMessage: 'The SSO callback token is invalid.' }],
          }
        }),
      }

      const outcome = await completeStandaloneSsoCallback({
        url: 'loopnow://sso-callback?rotating_token_nonce=expired_nonce',
        clerk: { client: { signIn }, setActive: jest.fn() },
        t: enUS,
      })

      expect(outcome).toEqual({
        status: 'error',
        message: 'The SSO callback token is invalid.',
      })
    })
  })
})
