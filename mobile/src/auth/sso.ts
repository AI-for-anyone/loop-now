import Constants from 'expo-constants'
import type { Messages } from '../i18n'

export type OAuthProviderStrategy = 'oauth_google' | 'oauth_github' | 'oauth_apple'

export const DEFAULT_APP_SCHEME = 'loopnow'
export const SSO_CALLBACK_PATH = 'sso-callback'

export interface ClerkLikeError {
  code?: string
  message?: string
  longMessage?: string
  errors?: Array<{ code?: string; message?: string; longMessage?: string }>
}

export interface ParsedSsoCallback {
  url: string
  rotatingTokenNonce: string | null
  error: string | null
  errorDescription: string | null
}

export type SsoOutcome =
  | { status: 'signed_in'; sessionId: string }
  | { status: 'cancelled' }
  | { status: 'error'; message: string }

export type StandaloneCallbackOutcome =
  | { status: 'ignored' }
  | { status: 'signed_in'; sessionId: string }
  | { status: 'error'; message: string }

export interface SsoFlowResultLike {
  createdSessionId: string | null
  authSessionResult: { type: string; url?: string } | null
  setActive?: (params: { session: string | null }) => Promise<void>
  signIn?: {
    status?: string | null
    createdSessionId?: string | null
    firstFactorVerification?: {
      status?: string | null
      error?: ClerkLikeError | null
    } | null
  } | null
  signUp?: {
    status?: string | null
    createdSessionId?: string | null
    verifications?: {
      externalAccount?: {
        status?: string | null
        error?: ClerkLikeError | null
      } | null
    } | null
  } | null
}

export interface StandaloneClerkClientLike {
  client?: {
    signIn?: {
      id?: string | null
      status?: string | null
      createdSessionId?: string | null
      firstFactorVerification?: {
        status?: string | null
        error?: ClerkLikeError | null
      } | null
      reload: (params?: { rotatingTokenNonce?: string }) => Promise<unknown>
    } | null
    signUp?: {
      status?: string | null
      createdSessionId?: string | null
      verifications?: {
        externalAccount?: {
          status?: string | null
          error?: ClerkLikeError | null
        } | null
      } | null
      create: (params: { transfer: boolean }) => Promise<unknown>
    } | null
  } | null
  setActive?: (params: { session: string | null }) => Promise<void>
}

interface ClerkEnvironmentLike {
  __internal_environment?: {
    userSettings?: {
      authenticatableSocialStrategies?: unknown
      social?: Record<string, { enabled?: boolean; authenticatable?: boolean } | undefined>
    } | null
  } | null
}

// Whether the loaded Clerk instance lets people sign in with this provider, from the instance settings
// Clerk loads at start; null while they are not known. Sign in with Apple shows only when this is true,
// so nothing changes until Apple is set up on the instance.
export function isOAuthStrategyEnabled(clerk: unknown, strategy: OAuthProviderStrategy): boolean | null {
  let userSettings: NonNullable<ClerkEnvironmentLike['__internal_environment']>['userSettings']
  try {
    userSettings = (clerk as ClerkEnvironmentLike | null | undefined)?.__internal_environment?.userSettings
  } catch {
    return null
  }
  if (!userSettings) return null
  const strategies = userSettings.authenticatableSocialStrategies
  if (Array.isArray(strategies)) return strategies.includes(strategy)
  const provider = userSettings.social?.[strategy]
  if (!provider) return false
  return provider.enabled === true && provider.authenticatable !== false
}

export function getAppScheme(): string {
  const raw = Constants.expoConfig?.scheme
  const candidate = Array.isArray(raw) ? raw[0] : raw
  const normalized = typeof candidate === 'string' ? candidate.trim().toLowerCase() : ''
  return normalized || DEFAULT_APP_SCHEME
}

export function getSsoRedirectUrl(scheme = getAppScheme()): string {
  const normalized = scheme.trim().toLowerCase() || DEFAULT_APP_SCHEME
  return `${normalized}://${SSO_CALLBACK_PATH}`
}

function readTrimmedParam(params: URLSearchParams, key: string): string | null {
  const value = params.get(key)?.trim()
  return value ? value : null
}

export function parseSsoCallbackUrl(
  rawUrl: string | null | undefined,
  scheme = getAppScheme(),
): ParsedSsoCallback | null {
  const trimmed = (rawUrl ?? '').trim()
  if (!trimmed) return null

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  const expectedProtocol = `${(scheme.trim().toLowerCase() || DEFAULT_APP_SCHEME)}:`
  if (parsed.protocol.toLowerCase() !== expectedProtocol) {
    return null
  }

  const host = parsed.host.toLowerCase()
  const normalizedPath = parsed.pathname.replace(/^\/+|\/+$/g, '').toLowerCase()
  const matchesDoubleSlash = host === SSO_CALLBACK_PATH && normalizedPath === ''
  const matchesTripleSlash = host === '' && normalizedPath === SSO_CALLBACK_PATH
  if (!matchesDoubleSlash && !matchesTripleSlash) {
    return null
  }

  const hashQuery =
    parsed.hash && parsed.hash.includes('=')
      ? new URLSearchParams(parsed.hash.replace(/^#/, ''))
      : null

  const rotatingTokenNonce =
    readTrimmedParam(parsed.searchParams, 'rotating_token_nonce') ??
    (hashQuery ? readTrimmedParam(hashQuery, 'rotating_token_nonce') : null)
  const error =
    readTrimmedParam(parsed.searchParams, 'error') ??
    (hashQuery ? readTrimmedParam(hashQuery, 'error') : null)
  const errorDescription =
    readTrimmedParam(parsed.searchParams, 'error_description') ??
    (hashQuery ? readTrimmedParam(hashQuery, 'error_description') : null)

  return {
    url: trimmed,
    rotatingTokenNonce,
    error,
    errorDescription,
  }
}

export function describeClerkError(error: unknown, t: Messages): string {
  if (!error) return t.signIn.genericError
  const err = error as ClerkLikeError
  const first = Array.isArray(err.errors) && err.errors.length > 0 ? err.errors[0] : err
  const code = (first?.code ?? err.code ?? '').toLowerCase()
  const message = first?.longMessage ?? first?.message ?? err.longMessage ?? err.message ?? ''
  const lowerMessage = message.toLowerCase()

  if (
    code.includes('native_api') ||
    lowerMessage.includes('native api') ||
    lowerMessage.includes('native_api')
  ) {
    return t.signIn.nativeApiDisabled
  }
  if (
    code === 'form_identifier_exists' ||
    code === 'external_account_exists' ||
    code === 'identifier_already_exists'
  ) {
    return t.signIn.ssoAccountExists
  }
  if (
    code === 'strategy_for_user_invalid' ||
    code === 'oauth_strategy_disabled' ||
    code === 'external_account_not_enabled'
  ) {
    return t.signIn.ssoNotEnabled
  }

  return message.trim() || t.signIn.genericError
}

export async function finalizeSsoFlowResult(
  result: SsoFlowResultLike,
  t: Messages,
): Promise<SsoOutcome> {
  const browserType = result.authSessionResult?.type
  if (browserType === 'cancel' || browserType === 'dismiss') {
    return { status: 'cancelled' }
  }

  const sessionId =
    result.createdSessionId ??
    result.signUp?.createdSessionId ??
    result.signIn?.createdSessionId ??
    null

  if (sessionId) {
    try {
      if (result.setActive) {
        await result.setActive({ session: sessionId })
      }
      return { status: 'signed_in', sessionId }
    } catch (cause) {
      return { status: 'error', message: describeClerkError(cause, t) }
    }
  }

  if (!result.authSessionResult || browserType !== 'success') {
    return { status: 'error', message: t.signIn.ssoIncomplete }
  }

  const signUpError = result.signUp?.verifications?.externalAccount?.error
  if (signUpError) {
    return { status: 'error', message: describeClerkError(signUpError, t) }
  }

  const signInError = result.signIn?.firstFactorVerification?.error
  if (signInError) {
    return { status: 'error', message: describeClerkError(signInError, t) }
  }

  const parsed = parseSsoCallbackUrl(result.authSessionResult.url)
  if (parsed?.errorDescription) {
    return { status: 'error', message: parsed.errorDescription }
  }
  if (parsed?.error || !parsed?.rotatingTokenNonce) {
    return { status: 'error', message: t.signIn.ssoCallbackInvalid }
  }

  return { status: 'error', message: t.signIn.ssoIncomplete }
}

export async function completeStandaloneSsoCallback({
  url,
  clerk,
  t,
  scheme,
}: {
  url: string | null | undefined
  clerk: StandaloneClerkClientLike | null | undefined
  t: Messages
  scheme?: string
}): Promise<StandaloneCallbackOutcome> {
  const parsed = parseSsoCallbackUrl(url, scheme)
  if (!parsed) {
    return { status: 'ignored' }
  }

  if (parsed.errorDescription) {
    return { status: 'error', message: parsed.errorDescription }
  }
  if (parsed.error || !parsed.rotatingTokenNonce) {
    return { status: 'error', message: t.signIn.ssoCallbackInvalid }
  }

  const signIn = clerk?.client?.signIn
  const signUp = clerk?.client?.signUp
  if (!signIn?.id) {
    return { status: 'error', message: t.signIn.ssoCallbackInvalid }
  }

  try {
    await signIn.reload({ rotatingTokenNonce: parsed.rotatingTokenNonce })
    if (signIn.firstFactorVerification?.status === 'transferable' && signUp) {
      await signUp.create({ transfer: true })
    }
    const outcome = await finalizeSsoFlowResult(
      {
        createdSessionId: signUp?.createdSessionId ?? signIn.createdSessionId ?? null,
        authSessionResult: { type: 'success', url: parsed.url },
        setActive: clerk?.setActive,
        signIn,
        signUp,
      },
      t,
    )
    if (outcome.status === 'cancelled') {
      return { status: 'error', message: t.signIn.ssoCallbackInvalid }
    }
    return outcome
  } catch (cause) {
    return { status: 'error', message: describeClerkError(cause, t) }
  }
}
