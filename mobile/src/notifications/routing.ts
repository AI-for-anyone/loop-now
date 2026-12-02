import { isPushEventKind, type PushEventKind, type RelayHost } from '../relay/types'

const RELAY_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.loop-now\.app$/i
const MAX_PATH_LENGTH = 512
const DISALLOWED_PATH_DELIMITERS_RE = /["\\<>`{}|^]/

function hasDisallowedPathChar(value: string): boolean {
  if (DISALLOWED_PATH_DELIMITERS_RE.test(value)) return true
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x20 || code >= 0x7f) return true
  }
  return false
}

export interface HostEventNotification {
  hostId: string
  hostname: string
  kind: PushEventKind | null
  path: string
  count: number
  eventId: string | null
  createdAt: string | null
  title: string | null
  body: string | null
  // Stable identifier for deduplicating cold-start + listener delivery of the same tap.
  responseKey: string
}

export interface NotificationContentLike {
  title?: string | null
  body?: string | null
  data?: Record<string, unknown> | null
}

export interface NotificationLike {
  date?: number
  request?: {
    identifier?: string | null
    content?: NotificationContentLike | null
    trigger?: unknown
  } | null
}

export interface NotificationResponseLike {
  actionIdentifier?: string
  notification?: NotificationLike | null
}

export function isAllowedRelayHostname(raw: string | null | undefined): boolean {
  if (!raw) return false
  const normalized = raw.trim().toLowerCase().replace(/\.$/, '')
  return RELAY_HOSTNAME_RE.test(normalized)
}

// Validates a console path from push notification data.
// Must start with "/" (not "//"), stay within 512 printable ASCII characters without disallowed
// delimiters, and keep the origin unchanged when resolved against an https origin.
// Query strings (?record=...) and hash fragments (#run-...) are preserved.
export function sanitizeNotificationPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/'
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_PATH_LENGTH) return '/'
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) return '/'
  if (hasDisallowedPathChar(trimmed)) return '/'
  try {
    const sentinel = 'https://host.loop-now.app'
    const parsed = new URL(trimmed, sentinel)
    if (parsed.origin !== sentinel) return '/'
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return '/'
  }
}

function readStringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

interface RemoteMessageLike {
  data?: Record<string, unknown> | null
  notification?: {
    title?: string | null
    body?: string | null
  } | null
}

function extractRemoteMessage(trigger: unknown): RemoteMessageLike | null {
  if (!trigger || typeof trigger !== 'object') return null
  const remote = (trigger as { remoteMessage?: unknown }).remoteMessage
  if (!remote || typeof remote !== 'object') return null
  return remote as RemoteMessageLike
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// iOS hands remote notifications over as the whole APNs payload in trigger.payload: `aps` and the
// relay's keys under `body` (expo-notifications fills content.data from that key).
function extractApnsPayload(trigger: unknown): Record<string, unknown> | null {
  if (!isRecord(trigger)) return null
  const payload = trigger.payload
  return isRecord(payload) ? payload : null
}

function extractApnsAlert(trigger: unknown): { title: string | null; body: string | null } {
  const aps = extractApnsPayload(trigger)?.aps
  const alert = isRecord(aps) ? aps.alert : null
  if (typeof alert === 'string') return { title: null, body: alert.trim() || null }
  if (!isRecord(alert)) return { title: null, body: null }
  return {
    title: typeof alert.title === 'string' ? alert.title.trim() || null : null,
    body: typeof alert.body === 'string' ? alert.body.trim() || null : null,
  }
}

// The first place that carries the relay's keys: content.data, Android's remoteMessage.data, or the
// iOS APNs payload (under body, or at its top level).
function extractRawData(notification: NotificationLike | null | undefined): Record<string, unknown> | null {
  const trigger = notification?.request?.trigger
  const apnsPayload = extractApnsPayload(trigger)
  const candidates = [
    notification?.request?.content?.data,
    extractRemoteMessage(trigger)?.data,
    apnsPayload?.body,
    apnsPayload,
  ]
  for (const candidate of candidates) {
    if (isRecord(candidate) && typeof candidate.type === 'string') return candidate
  }
  return null
}

// Parses a foreground notification or a tapped notification response into a validated HostEventNotification.
// Returns null for unknown notification types or payloads missing required computer identifiers.
export function parseHostEventNotification(
  notification: NotificationLike | null | undefined,
): HostEventNotification | null {
  if (!notification) return null
  const data = extractRawData(notification)
  if (!data) return null

  const type = readStringField(data, 'type')
  if (type !== 'host_event') return null

  const hostId = readStringField(data, 'hostId')
  const rawHostname = readStringField(data, 'hostname')
  if (!hostId || !rawHostname) return null

  const hostname = rawHostname.toLowerCase().replace(/\.$/, '')
  if (!isAllowedRelayHostname(hostname)) return null

  const rawKind = readStringField(data, 'kind')
  const kind = isPushEventKind(rawKind) ? rawKind : null
  const path = sanitizeNotificationPath(data.path)

  // FCM data values are strings; an APNs payload may carry the count as a number.
  const rawCount = typeof data.count === 'number' ? String(data.count) : readStringField(data, 'count')
  const parsedCount = rawCount ? Number.parseInt(rawCount, 10) : 1
  const count = Number.isFinite(parsedCount) && parsedCount > 0 ? parsedCount : 1

  const eventId = readStringField(data, 'eventId')
  const createdAt = readStringField(data, 'createdAt')

  const remoteNotif = extractRemoteMessage(notification.request?.trigger)?.notification
  const apnsAlert = extractApnsAlert(notification.request?.trigger)
  const title =
    (typeof notification.request?.content?.title === 'string' && notification.request.content.title.trim()) ||
    (typeof remoteNotif?.title === 'string' && remoteNotif.title.trim()) ||
    apnsAlert.title ||
    null
  const body =
    (typeof notification.request?.content?.body === 'string' && notification.request.content.body.trim()) ||
    (typeof remoteNotif?.body === 'string' && remoteNotif.body.trim()) ||
    apnsAlert.body ||
    null

  const requestId = notification.request?.identifier?.trim() || ''
  const datePart = typeof notification.date === 'number' ? String(notification.date) : ''
  const responseKey = eventId
    ? `event:${eventId}`
    : requestId
      ? `req:${requestId}:${datePart}`
      : `tap:${hostId}:${kind ?? 'unknown'}:${path}:${createdAt ?? datePart}`

  return {
    hostId,
    hostname,
    kind,
    path,
    count,
    eventId,
    createdAt,
    title,
    body,
    responseKey,
  }
}

export function parseHostEventNotificationResponse(
  response: NotificationResponseLike | null | undefined,
): HostEventNotification | null {
  if (!response?.notification) return null
  return parseHostEventNotification(response.notification)
}

export type HostMatchResult =
  | { status: 'matched'; host: RelayHost; path: string }
  | { status: 'offline'; host: RelayHost; path: string }
  | { status: 'not_found' }

// Matches a validated host event against the signed-in account's computers.
// Verifies the host belongs to this account (and its hostname matches or is a valid relay host)
// so a notification can never steer the WebView to an unauthorized origin.
export function matchNotificationHost(
  event: Pick<HostEventNotification, 'hostId' | 'hostname' | 'path'>,
  hosts: readonly RelayHost[],
): HostMatchResult {
  const byId = hosts.find((item) => item.id === event.hostId)
  const match =
    byId ??
    hosts.find(
      (item) => item.hostname.trim().toLowerCase() === event.hostname.trim().toLowerCase(),
    )
  if (!match) {
    return { status: 'not_found' }
  }
  if (!isAllowedRelayHostname(match.hostname)) {
    return { status: 'not_found' }
  }
  if (!match.online) {
    return { status: 'offline', host: match, path: event.path }
  }
  return { status: 'matched', host: match, path: event.path }
}
