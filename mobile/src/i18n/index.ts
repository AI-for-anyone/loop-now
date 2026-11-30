import { useMemo } from 'react'
import { useLocales } from 'expo-localization'
import { enUS, type Messages } from './en-US'
import { zhCN } from './zh-CN'

export type Locale = 'en-US' | 'zh-CN'

export interface LocaleHint {
  languageTag?: string | null
  languageCode?: string | null
}

export function resolveLocale(locales: readonly LocaleHint[] | null | undefined): Locale {
  for (const item of locales ?? []) {
    const code = (item.languageCode ?? '').toLowerCase()
    const tag = (item.languageTag ?? '').toLowerCase()
    if (code === 'zh' || tag.startsWith('zh')) {
      return 'zh-CN'
    }
    if (code || tag) {
      return 'en-US'
    }
  }
  return 'en-US'
}

export function getMessages(locale: Locale): Messages {
  return locale === 'zh-CN' ? zhCN : enUS
}

export function formatLastSeen(iso: string | null, messages: Messages, nowMs = Date.now()): string {
  if (!iso) return messages.computers.neverConnected
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) return messages.computers.neverConnected
  const diffMs = Math.max(0, nowMs - parsed)
  const minutes = Math.floor(diffMs / 60_000)
  if (minutes < 1) return messages.computers.lastSeen(messages.time.justNow)
  if (minutes < 60) return messages.computers.lastSeen(messages.time.minutesAgo(minutes))
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return messages.computers.lastSeen(messages.time.hoursAgo(hours))
  const days = Math.floor(hours / 24)
  return messages.computers.lastSeen(messages.time.daysAgo(days))
}

export function useI18n(): { locale: Locale; t: Messages } {
  const locales = useLocales()
  return useMemo(() => {
    const locale = resolveLocale(locales)
    return { locale, t: getMessages(locale) }
  }, [locales])
}

export type { Messages }
