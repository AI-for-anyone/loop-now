import { t } from '@/i18n'
import { grouped } from '@/i18n/format'
import { locale } from '@/i18n/locale'
import { percent, tokens, type CallFigures, type ContextLevel } from './call-stats'

// The words and colours the ring and the card share.
export const none = () => t.callStats.none
export const formatCount = (value: number) => grouped(locale, value)
export const levelStroke: Record<ContextLevel, string> = { calm: 'stroke-riso-blue', warning: 'stroke-attention', danger: 'stroke-red' }
export const levelText: Record<ContextLevel, string> = { calm: 'text-riso-blue', warning: 'text-[color-mix(in_srgb,var(--attention)_62%,var(--ink))]', danger: 'text-red-text' }

// The ring's words: the share (used / window), or what is missing; said to come from an earlier call when it does.
export function ringText(f: CallFigures): string {
  if (f.context === null) return t.callStats.ringNone
  const text = f.window === null || f.share === null ? t.callStats.ringNoWindow(tokens(f.context)) : t.callStats.ring(tokens(f.context), tokens(f.window), percent(f.share))
  return f.contextFromEarlier ? t.callStats.fromEarlier(text) : text
}
