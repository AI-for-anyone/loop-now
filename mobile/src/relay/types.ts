export interface RelayHost {
  id: string
  name: string | null
  hostname: string
  url: string
  online: boolean
  lastSeenAt: string | null
}

export interface ListHostsResponse {
  hosts: RelayHost[]
}

export interface OpenHostResponse {
  redirectTo: string
}

export type PushPlatform = 'android' | 'ios'

// Which APNs gateway an iOS token belongs to: development and simulator builds use the sandbox,
// TestFlight and App Store builds use production.
export type PushEnvironment = 'sandbox' | 'production'

export function isPushEnvironment(raw: unknown): raw is PushEnvironment {
  return raw === 'sandbox' || raw === 'production'
}

export type PushEventKind =
  | 'approval_requested'
  | 'question_asked'
  | 'task_finished'
  | 'task_blocked'
  | 'reply_finished'

export const ALL_PUSH_EVENT_KINDS: readonly PushEventKind[] = [
  'approval_requested',
  'question_asked',
  'task_finished',
  'task_blocked',
  'reply_finished',
]

export const DEFAULT_PUSH_EVENT_KINDS: readonly PushEventKind[] = [
  'approval_requested',
  'question_asked',
  'task_finished',
  'task_blocked',
]

const KNOWN_PUSH_EVENT_KINDS = new Set<string>(ALL_PUSH_EVENT_KINDS)

export function isPushEventKind(raw: unknown): raw is PushEventKind {
  return typeof raw === 'string' && KNOWN_PUSH_EVENT_KINDS.has(raw)
}

export interface RegisterPushTokenRequest {
  platform: PushPlatform
  token: string
  // iOS only; ignored for Android tokens.
  environment?: PushEnvironment | null
  deviceName?: string | null
  appVersion?: string | null
  locale?: string | null
  kinds?: readonly PushEventKind[] | null
}

export interface RegisteredPushToken {
  platform: PushPlatform
  environment: PushEnvironment | null
  deviceName: string | null
  appVersion: string | null
  locale: string
  kinds: PushEventKind[]
  createdAt: string
  updatedAt: string
}

export type RelayErrorCode =
  | 'invalid_request'
  | 'unauthorized'
  | 'not_found'
  | 'host_offline'
  | 'host_refused'
  | 'host_outdated'
  | 'host_timeout'
  | 'rate_limited'
  | 'busy'
  | 'upstream_error'
  | 'not_configured'
  | 'internal_error'
  | 'unreachable'
  | 'unknown'

const KNOWN_ERROR_CODES = new Set<string>([
  'invalid_request',
  'unauthorized',
  'not_found',
  'host_offline',
  'host_refused',
  'host_outdated',
  'host_timeout',
  'rate_limited',
  'busy',
  'upstream_error',
  'not_configured',
  'internal_error',
])

export function toRelayErrorCode(raw: unknown): RelayErrorCode {
  if (typeof raw === 'string' && KNOWN_ERROR_CODES.has(raw)) {
    return raw as RelayErrorCode
  }
  return 'unknown'
}

export class RelayApiError extends Error {
  readonly status: number
  readonly code: RelayErrorCode
  readonly serverMessage: string | null
  readonly hostStatus: number | null
  // Seconds from the response's Retry-After header (a 409 busy says when to try again), else null.
  readonly retryAfterSeconds: number | null

  constructor(init: {
    status: number
    code: RelayErrorCode
    serverMessage?: string | null
    hostStatus?: number | null
    retryAfterSeconds?: number | null
  }) {
    super(init.serverMessage ?? init.code)
    this.name = 'RelayApiError'
    this.status = init.status
    this.code = init.code
    this.serverMessage = init.serverMessage ?? null
    this.hostStatus = init.hostStatus ?? null
    this.retryAfterSeconds = init.retryAfterSeconds ?? null
  }
}
