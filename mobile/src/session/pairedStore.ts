import * as SecureStore from 'expo-secure-store'

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>
  setItem(key: string, value: string): Promise<void>
  deleteItem(key: string): Promise<void>
}

export interface PairedHostRecord {
  hostname: string
  pairedAt: string
}

export type PairedHostMap = Record<string, PairedHostRecord>

const KEY_PREFIX = 'loopnow_paired_hosts_v1_'

function storageKeyForUser(userId: string): string {
  // SecureStore keys on Android/iOS allow [A-Za-z0-9._-].
  const safeId = userId.replace(/[^A-Za-z0-9._-]/g, '_')
  return `${KEY_PREFIX}${safeId}`
}

export const secureStoreAdapter: KeyValueStorage = {
  async getItem(key: string): Promise<string | null> {
    return SecureStore.getItemAsync(key)
  },
  async setItem(key: string, value: string): Promise<void> {
    await SecureStore.setItemAsync(key, value)
  },
  async deleteItem(key: string): Promise<void> {
    await SecureStore.deleteItemAsync(key)
  },
}

export interface PairedStore {
  getAll(userId: string): Promise<PairedHostMap>
  isPaired(userId: string, hostId: string, hostname: string): Promise<boolean>
  markPaired(userId: string, hostId: string, hostname: string, pairedAt?: string): Promise<void>
  clearHost(userId: string, hostId: string): Promise<void>
  clearUser(userId: string): Promise<void>
}

function parseMap(raw: string | null): PairedHostMap {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: PairedHostMap = {}
    for (const [hostId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        value &&
        typeof value === 'object' &&
        typeof (value as { hostname?: unknown }).hostname === 'string' &&
        typeof (value as { pairedAt?: unknown }).pairedAt === 'string'
      ) {
        out[hostId] = {
          hostname: (value as { hostname: string }).hostname,
          pairedAt: (value as { pairedAt: string }).pairedAt,
        }
      }
    }
    return out
  } catch {
    return {}
  }
}

export function createPairedStore(storage: KeyValueStorage = secureStoreAdapter): PairedStore {
  return {
    async getAll(userId: string): Promise<PairedHostMap> {
      if (!userId) return {}
      try {
        const raw = await storage.getItem(storageKeyForUser(userId))
        return parseMap(raw)
      } catch {
        return {}
      }
    },

    async isPaired(userId: string, hostId: string, hostname: string): Promise<boolean> {
      const map = await this.getAll(userId)
      const existing = map[hostId]
      if (!existing) return false
      return existing.hostname.toLowerCase() === hostname.toLowerCase()
    },

    async markPaired(
      userId: string,
      hostId: string,
      hostname: string,
      pairedAt = new Date().toISOString(),
    ): Promise<void> {
      if (!userId || !hostId || !hostname) return
      const map = await this.getAll(userId)
      map[hostId] = { hostname, pairedAt }
      await storage.setItem(storageKeyForUser(userId), JSON.stringify(map))
    },

    async clearHost(userId: string, hostId: string): Promise<void> {
      if (!userId || !hostId) return
      const map = await this.getAll(userId)
      if (!(hostId in map)) return
      delete map[hostId]
      if (Object.keys(map).length === 0) {
        await storage.deleteItem(storageKeyForUser(userId))
      } else {
        await storage.setItem(storageKeyForUser(userId), JSON.stringify(map))
      }
    },

    async clearUser(userId: string): Promise<void> {
      if (!userId) return
      await storage.deleteItem(storageKeyForUser(userId))
    },
  }
}

export function createMemoryStorage(): KeyValueStorage {
  const data = new Map<string, string>()
  return {
    async getItem(key: string) {
      return data.get(key) ?? null
    },
    async setItem(key: string, value: string) {
      data.set(key, value)
    },
    async deleteItem(key: string) {
      data.delete(key)
    },
  }
}
