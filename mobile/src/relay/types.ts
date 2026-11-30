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

export type RelayErrorCode =
  | 'invalid_request'
  | 'unauthorized'
  | 'not_found'
  | 'host_offline'
  | 'host_refused'
  | 'host_outdated'
  | 'host_timeout'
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

  constructor(init: {
    status: number
    code: RelayErrorCode
    serverMessage?: string | null
    hostStatus?: number | null
  }) {
    super(init.serverMessage ?? init.code)
    this.name = 'RelayApiError'
    this.status = init.status
    this.code = init.code
    this.serverMessage = init.serverMessage ?? null
    this.hostStatus = init.hostStatus ?? null
  }
}
