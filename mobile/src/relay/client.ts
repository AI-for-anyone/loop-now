import { DEFAULT_RELAY_URL, normalizeOrigin } from '../config/env'
import { sanitizeDeviceSegment } from './deviceName'
import {
  isPushEnvironment,
  isPushEventKind,
  RelayApiError,
  toRelayErrorCode,
  type OpenHostResponse,
  type PushEventKind,
  type RegisteredPushToken,
  type RegisterPushTokenRequest,
  type RelayHost,
} from './types'

export type GetTokenFn = (options?: { skipCache?: boolean }) => Promise<string | null>

export interface RelayClientOptions {
  baseUrl?: string
  getToken: GetTokenFn
  fetchImpl?: typeof fetch
  onUnauthorized?: () => void
  // Waits between retries of deleteAccount; tests pass one that does not wait.
  sleep?: (ms: number) => Promise<void>
}

export interface OpenHostOptions {
  deviceName?: string | null
  signal?: AbortSignal
}

export interface UnregisterPushTokenOptions {
  skipCache?: boolean
  suppressUnauthorizedCallback?: boolean
  signal?: AbortSignal
}

export interface RelayClient {
  readonly baseUrl: string
  listHosts(signal?: AbortSignal): Promise<RelayHost[]>
  openHost(hostId: string, options?: OpenHostOptions): Promise<OpenHostResponse>
  registerPushToken(
    request: RegisterPushTokenRequest,
    signal?: AbortSignal,
  ): Promise<RegisteredPushToken>
  unregisterPushToken(token: string, options?: UnregisterPushTokenOptions): Promise<void>
  // DELETE /v1/app/account: the relay forgets this person's account, its computers' registrations and
  // its phones. Resolves on 204 only (also when there was nothing to delete); any other status, another
  // 2xx included, throws. Retries a busy computer and a Cloudflare hiccup a few times, then throws the
  // last RelayApiError.
  deleteAccount(): Promise<void>
}

// deleteAccount: how many calls at most, and how long a 409 busy may ask the app to wait.
export const DELETE_ACCOUNT_MAX_ATTEMPTS = 4
const DELETE_ACCOUNT_BUSY_DEFAULT_SECONDS = 2
const DELETE_ACCOUNT_BUSY_MAX_SECONDS = 10

// How long to wait before calling DELETE /v1/app/account again after this error, or null to give up.
// The call is safe to repeat (docs/api.md in loop-now-backend): 409 busy waits as Retry-After says
// (1–10 s), 502 upstream_error backs off 1 s, 2 s, 4 s; anything else is final.
export function deleteAccountRetryDelayMs(error: unknown, attempt: number): number | null {
  if (attempt >= DELETE_ACCOUNT_MAX_ATTEMPTS || !(error instanceof RelayApiError)) return null
  if (error.status === 409 && error.code === 'busy') {
    const seconds = error.retryAfterSeconds ?? DELETE_ACCOUNT_BUSY_DEFAULT_SECONDS
    return Math.min(DELETE_ACCOUNT_BUSY_MAX_SECONDS, Math.max(1, seconds)) * 1000
  }
  if (error.status === 502 && error.code === 'upstream_error') {
    return 1000 * 2 ** (attempt - 1)
  }
  return null
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function parseRetryAfterSeconds(headers: Headers | null | undefined): number | null {
  const raw = headers?.get('Retry-After')?.trim()
  if (!raw || !/^[0-9]{1,6}$/.test(raw)) return null
  return Number(raw)
}

interface RawRelayErrorEnvelope {
  error?: {
    code?: unknown
    message?: unknown
    hostStatus?: unknown
  }
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

function parseRelayHost(raw: unknown): RelayHost | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (
    typeof record.id !== 'string' ||
    !record.id ||
    typeof record.hostname !== 'string' ||
    !record.hostname ||
    typeof record.online !== 'boolean'
  ) {
    return null
  }
  const name = typeof record.name === 'string' ? record.name : null
  const lastSeenAt = typeof record.lastSeenAt === 'string' ? record.lastSeenAt : null
  const url =
    typeof record.url === 'string' && record.url
      ? record.url
      : `https://${record.hostname}`
  return {
    id: record.id,
    name,
    hostname: record.hostname,
    url,
    online: record.online,
    lastSeenAt,
  }
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function toRelayApiError(status: number, body: unknown, headers?: Headers | null): RelayApiError {
  const envelope = body as RawRelayErrorEnvelope | null
  const inner = envelope && typeof envelope === 'object' ? envelope.error : undefined
  const code =
    inner && typeof inner === 'object'
      ? toRelayErrorCode(inner.code)
      : status === 401
        ? 'unauthorized'
        : 'unknown'
  const serverMessage =
    inner && typeof inner === 'object' && typeof inner.message === 'string'
      ? inner.message
      : null
  const hostStatus =
    inner && typeof inner === 'object' && typeof inner.hostStatus === 'number'
      ? inner.hostStatus
      : null
  return new RelayApiError({
    status,
    code,
    serverMessage,
    hostStatus,
    retryAfterSeconds: parseRetryAfterSeconds(headers),
  })
}

const APP_VERSION_RE = /^[A-Za-z0-9.+_-]{1,32}$/
const LOCALE_RE = /^[A-Za-z0-9_-]{1,35}$/

function parseRegisteredPushToken(raw: unknown): RegisteredPushToken | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (
    (record.platform !== 'android' && record.platform !== 'ios') ||
    typeof record.locale !== 'string' ||
    !Array.isArray(record.kinds) ||
    typeof record.createdAt !== 'string' ||
    typeof record.updatedAt !== 'string'
  ) {
    return null
  }
  const kinds = record.kinds.filter((item): item is PushEventKind => isPushEventKind(item))
  return {
    platform: record.platform,
    environment: isPushEnvironment(record.environment) ? record.environment : null,
    deviceName: typeof record.deviceName === 'string' ? record.deviceName : null,
    appVersion: typeof record.appVersion === 'string' ? record.appVersion : null,
    locale: record.locale,
    kinds,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

export function createRelayClient(options: RelayClientOptions): RelayClient {
  const baseUrl = normalizeOrigin(options.baseUrl, DEFAULT_RELAY_URL)
  const fetchFn = options.fetchImpl ?? globalThis.fetch

  async function requestJson(
    path: string,
    init: {
      method: 'GET' | 'POST' | 'DELETE'
      body?: string
      signal?: AbortSignal
      initialSkipCache?: boolean
      suppressUnauthorizedCallback?: boolean
      // The only success status the caller accepts; any other 2xx is an error (code unknown).
      expectStatus?: number
    },
  ): Promise<unknown> {
    const notifyUnauthorized = () => {
      if (!init.suppressUnauthorizedCallback) {
        options.onUnauthorized?.()
      }
    }

    const attempt = async (skipCache: boolean): Promise<Response> => {
      const token = await options.getToken({ skipCache })
      if (!token) {
        throw new RelayApiError({ status: 401, code: 'unauthorized' })
      }
      const headers: Record<string, string> = {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      }
      if (init.body !== undefined) {
        headers['Content-Type'] = 'application/json'
      }
      try {
        return await fetchFn(`${baseUrl}${path}`, {
          method: init.method,
          headers,
          body: init.body,
          signal: init.signal,
        })
      } catch (cause) {
        if (isAbortError(cause)) throw cause
        throw new RelayApiError({ status: 0, code: 'unreachable' })
      }
    }

    const firstSkipCache = init.initialSkipCache === true
    let response: Response
    try {
      response = await attempt(firstSkipCache)
    } catch (error) {
      if (error instanceof RelayApiError && error.status === 401) {
        notifyUnauthorized()
      }
      throw error
    }

    if (response.status === 401) {
      if (firstSkipCache) {
        const errorBody = await parseJsonSafe(response)
        notifyUnauthorized()
        throw toRelayApiError(401, errorBody)
      }
      // Contract: on 401 unauthorized, fetch a fresh Clerk session token and retry once.
      try {
        response = await attempt(true)
      } catch (error) {
        if (error instanceof RelayApiError && error.status === 401) {
          notifyUnauthorized()
        }
        throw error
      }
      if (response.status === 401) {
        const errorBody = await parseJsonSafe(response)
        notifyUnauthorized()
        throw toRelayApiError(401, errorBody)
      }
    }

    const parsed = await parseJsonSafe(response)
    if (!response.ok) {
      throw toRelayApiError(response.status, parsed, response.headers)
    }
    if (init.expectStatus !== undefined && response.status !== init.expectStatus) {
      throw new RelayApiError({
        status: response.status,
        code: 'unknown',
        serverMessage: `Expected ${init.expectStatus} from the relay, got ${response.status}.`,
      })
    }
    return parsed
  }

  return {
    baseUrl,
    async listHosts(signal?: AbortSignal): Promise<RelayHost[]> {
      const data = await requestJson('/v1/app/hosts', { method: 'GET', signal })
      if (!data || typeof data !== 'object' || !Array.isArray((data as { hosts?: unknown }).hosts)) {
        throw new RelayApiError({ status: 502, code: 'unknown', serverMessage: 'Unexpected host list response.' })
      }
      const rawHosts = (data as { hosts: unknown[] }).hosts
      return rawHosts.map(parseRelayHost).filter((host): host is RelayHost => host !== null)
    },

    async openHost(hostId: string, openOptions?: OpenHostOptions): Promise<OpenHostResponse> {
      const cleanedName = sanitizeDeviceSegment(openOptions?.deviceName)
      const body = cleanedName
        ? JSON.stringify({ deviceName: Array.from(cleanedName).slice(0, 64).join('') })
        : undefined
      const data = await requestJson(`/v1/app/open/${encodeURIComponent(hostId)}`, {
        method: 'POST',
        body,
        signal: openOptions?.signal,
      })
      const redirectTo =
        data && typeof data === 'object' ? (data as { redirectTo?: unknown }).redirectTo : undefined
      if (typeof redirectTo !== 'string' || !redirectTo.trim()) {
        throw new RelayApiError({ status: 502, code: 'unknown', serverMessage: 'Missing redirectTo in open response.' })
      }
      return { redirectTo }
    },

    async registerPushToken(
      request: RegisterPushTokenRequest,
      signal?: AbortSignal,
    ): Promise<RegisteredPushToken> {
      const payload: Record<string, unknown> = {
        platform: request.platform,
        token: request.token.trim(),
      }
      if (request.platform === 'ios' && isPushEnvironment(request.environment)) {
        payload.environment = request.environment
      }
      const cleanedName = sanitizeDeviceSegment(request.deviceName)
      if (cleanedName) {
        payload.deviceName = Array.from(cleanedName).slice(0, 64).join('')
      }
      const trimmedVersion = (request.appVersion ?? '').trim()
      if (trimmedVersion && APP_VERSION_RE.test(trimmedVersion)) {
        payload.appVersion = trimmedVersion
      }
      const trimmedLocale = (request.locale ?? '').trim()
      if (trimmedLocale && LOCALE_RE.test(trimmedLocale)) {
        payload.locale = trimmedLocale
      }
      if (request.kinds !== undefined && request.kinds !== null) {
        payload.kinds = [...new Set(request.kinds)]
      }

      const data = await requestJson('/v1/app/push-tokens', {
        method: 'POST',
        body: JSON.stringify(payload),
        signal,
      })
      const pushToken =
        data && typeof data === 'object'
          ? parseRegisteredPushToken((data as { pushToken?: unknown }).pushToken)
          : null
      if (!pushToken) {
        throw new RelayApiError({
          status: 502,
          code: 'unknown',
          serverMessage: 'Unexpected push token registration response.',
        })
      }
      return pushToken
    },

    async unregisterPushToken(token: string, unregisterOptions?: UnregisterPushTokenOptions): Promise<void> {
      const trimmed = token.trim()
      if (!trimmed) return
      await requestJson('/v1/app/push-tokens', {
        method: 'DELETE',
        body: JSON.stringify({ token: trimmed }),
        signal: unregisterOptions?.signal,
        initialSkipCache: unregisterOptions?.skipCache,
        suppressUnauthorizedCallback: unregisterOptions?.suppressUnauthorizedCallback,
      })
    },

    async deleteAccount(): Promise<void> {
      const sleep = options.sleep ?? defaultSleep
      for (let attempt = 1; ; attempt += 1) {
        try {
          // A session token fetched right before each call, as the contract asks. Only 204 means the
          // relay forgot the account: any other answer, 2xx included, keeps the Clerk user (an error,
          // not retried).
          await requestJson('/v1/app/account', { method: 'DELETE', initialSkipCache: true, expectStatus: 204 })
          return
        } catch (error) {
          const delay = deleteAccountRetryDelayMs(error, attempt)
          if (delay === null) throw error
          await sleep(delay)
        }
      }
    },
  }
}
