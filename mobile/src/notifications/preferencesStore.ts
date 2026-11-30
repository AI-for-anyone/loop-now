import { ALL_PUSH_EVENT_KINDS, type PushEventKind } from '../relay/types'
import { secureStoreAdapter, type KeyValueStorage } from '../session/pairedStore'

export type PushKindSwitches = Record<PushEventKind, boolean>

export interface NotificationPreferences {
  enabled: boolean
  kinds: PushKindSwitches
  permissionDismissed: boolean
}

export interface NotificationPreferencesStore {
  getPreferences(userId: string): Promise<NotificationPreferences>
  savePreferences(userId: string, prefs: NotificationPreferences): Promise<void>
  getLastRegisteredToken(userId: string): Promise<string | null>
  setLastRegisteredToken(userId: string, token: string): Promise<void>
  clearLastRegisteredToken(userId: string): Promise<void>
}

const PREFS_KEY_PREFIX = 'loopnow_notify_prefs_v1_'
const TOKEN_KEY_PREFIX = 'loopnow_push_token_v1_'

function safeUserKey(prefix: string, userId: string): string {
  const safeId = userId.replace(/[^A-Za-z0-9._-]/g, '_')
  return `${prefix}${safeId}`
}

export function defaultPushKindSwitches(): PushKindSwitches {
  return {
    approval_requested: true,
    question_asked: true,
    task_finished: true,
    task_blocked: true,
    reply_finished: false,
  }
}

export function defaultNotificationPreferences(): NotificationPreferences {
  return {
    enabled: true,
    kinds: defaultPushKindSwitches(),
    permissionDismissed: false,
  }
}

export function enabledKindsFromPreferences(prefs: Pick<NotificationPreferences, 'kinds'>): PushEventKind[] {
  return ALL_PUSH_EVENT_KINDS.filter((kind) => prefs.kinds[kind] === true)
}

function parsePreferences(raw: string | null): NotificationPreferences {
  const defaults = defaultNotificationPreferences()
  if (!raw) return defaults
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults
    const rawKinds =
      parsed.kinds && typeof parsed.kinds === 'object' && !Array.isArray(parsed.kinds)
        ? (parsed.kinds as Record<string, unknown>)
        : {}
    const kinds = defaultPushKindSwitches()
    for (const kind of ALL_PUSH_EVENT_KINDS) {
      if (typeof rawKinds[kind] === 'boolean') {
        kinds[kind] = rawKinds[kind]
      }
    }
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : defaults.enabled,
      kinds,
      permissionDismissed:
        typeof parsed.permissionDismissed === 'boolean'
          ? parsed.permissionDismissed
          : defaults.permissionDismissed,
    }
  } catch {
    return defaults
  }
}

export function createNotificationPreferencesStore(
  storage: KeyValueStorage = secureStoreAdapter,
): NotificationPreferencesStore {
  return {
    async getPreferences(userId: string): Promise<NotificationPreferences> {
      if (!userId) return defaultNotificationPreferences()
      try {
        const raw = await storage.getItem(safeUserKey(PREFS_KEY_PREFIX, userId))
        return parsePreferences(raw)
      } catch {
        return defaultNotificationPreferences()
      }
    },

    async savePreferences(userId: string, prefs: NotificationPreferences): Promise<void> {
      if (!userId) return
      await storage.setItem(safeUserKey(PREFS_KEY_PREFIX, userId), JSON.stringify(prefs))
    },

    async getLastRegisteredToken(userId: string): Promise<string | null> {
      if (!userId) return null
      try {
        const raw = await storage.getItem(safeUserKey(TOKEN_KEY_PREFIX, userId))
        const trimmed = raw?.trim() ?? ''
        return trimmed || null
      } catch {
        return null
      }
    },

    async setLastRegisteredToken(userId: string, token: string): Promise<void> {
      if (!userId) return
      const trimmed = token.trim()
      if (!trimmed) {
        await storage.deleteItem(safeUserKey(TOKEN_KEY_PREFIX, userId))
        return
      }
      await storage.setItem(safeUserKey(TOKEN_KEY_PREFIX, userId), trimmed)
    },

    async clearLastRegisteredToken(userId: string): Promise<void> {
      if (!userId) return
      await storage.deleteItem(safeUserKey(TOKEN_KEY_PREFIX, userId))
    },
  }
}
