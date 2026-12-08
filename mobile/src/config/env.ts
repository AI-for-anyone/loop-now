import Constants from 'expo-constants'

export const DEFAULT_RELAY_URL = 'https://relay.loop-now.app'
export const ENTRY_PAGE_ORIGIN = 'https://loop-now.app'
// The hosted demo of the console (sample data, canned replies, nothing real runs), opened from the
// sign-in screen's "Look around first" without an account.
export const DEMO_URL = `${ENTRY_PAGE_ORIGIN}/demo/`

export function normalizeOrigin(raw: string | undefined, fallback: string): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return fallback
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return fallback
    }
    return parsed.origin
  } catch {
    return fallback
  }
}

export function getClerkPublishableKey(): string {
  return (process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY ?? '').trim()
}

export function getRelayBaseUrl(): string {
  return normalizeOrigin(process.env.EXPO_PUBLIC_RELAY_URL, DEFAULT_RELAY_URL)
}

export function getRelayAllowedOrigins(relayBaseUrl = getRelayBaseUrl()): string[] {
  const origins = new Set<string>([DEFAULT_RELAY_URL, ENTRY_PAGE_ORIGIN])
  try {
    origins.add(new URL(relayBaseUrl).origin)
  } catch {
    // Ignore invalid override and keep canonical relay origins.
  }
  return [...origins]
}

export function getAppVersion(): string {
  const extraVersion = Constants.expoConfig?.extra?.appVersion
  if (typeof extraVersion === 'string' && extraVersion.trim()) {
    return extraVersion.trim()
  }
  const configVersion = Constants.expoConfig?.version
  if (typeof configVersion === 'string' && configVersion.trim()) {
    return configVersion.trim()
  }
  return '0.1.0'
}
