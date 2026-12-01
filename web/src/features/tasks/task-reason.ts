import type { Schemas } from '@/api/client'
import { t } from '@/i18n'

// The short sentence for a reason the platform wrote (its reasonCode), from the copy tables; a code this console does not
// know, and an Agent's or a person's own words (no code), show as written.
export function reasonText(item: { reason: string | null; reasonCode?: Schemas['TaskReasonCode'] | null }): string | null {
  const known = item.reasonCode ? (t.tasks.reasons as Record<string, string | undefined>)[item.reasonCode] : undefined
  return known ?? item.reason
}
