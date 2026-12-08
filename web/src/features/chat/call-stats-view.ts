import { t } from '@/i18n'
import { grouped } from '@/i18n/format'
import { locale } from '@/i18n/locale'
import { percent, perSecond, seconds, tokens, type CallFigures, type ContextLevel } from './call-stats'

// The words and colours the line, the ring and the card share.
export const none = () => t.callStats.none
export const formatCount = (value: number) => grouped(locale, value)
export const levelStroke: Record<ContextLevel, string> = { calm: 'stroke-riso-blue', warning: 'stroke-attention', danger: 'stroke-red' }
export const levelText: Record<ContextLevel, string> = { calm: 'text-riso-blue', warning: 'text-[color-mix(in_srgb,var(--attention)_62%,var(--ink))]', danger: 'text-red-text' }

// The ring's words: used / window (share), or what is missing.
export function ringText(f: CallFigures): string {
  if (f.context === null) return t.callStats.ringNone
  if (f.window === null || f.share === null) return t.callStats.ringNoWindow(tokens(f.context))
  return t.callStats.ring(tokens(f.context), tokens(f.window), percent(f.share))
}

// The figures of the line, each one segment: speed, time to first output, context, output.
export function lineSegments(f: CallFigures): string[] {
  const c = t.callStats
  return [
    c.speed(f.speed === null ? none() : perSecond(f.speed)),
    c.firstToken(f.firstTokenMs === null ? none() : seconds(f.firstTokenMs)),
    c.context(f.context === null ? none() : tokens(f.context), f.context === null || f.window === null ? null : tokens(f.window), f.share === null ? null : percent(f.share)),
    c.output(f.output === null ? none() : formatCount(f.output)),
  ]
}
