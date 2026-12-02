import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import type { RunnerHold } from './run-hold'

// What a held runtime shows when picked: why it can't run the Agent now, what the fix changes, and the fix as a button beside Cancel.
export function RunnerHoldPanel({ hold, onFix, onCancel }: { hold: RunnerHold; onFix: () => void; onCancel: () => void }) {
  return (
    <div role="group" aria-label={hold.reason} className="grid gap-1.5 px-3.5 py-3">
      <p className="text-[13.5px] leading-snug font-semibold text-ink">{hold.reason}</p>
      <p className="text-[12.5px] leading-snug text-ink-700">{hold.detail}</p>
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1.5">
        <Button type="button" size="sm" variant="secondary" onClick={onCancel}>
          {t.common.cancel}
        </Button>
        {hold.fix && (
          <Button type="button" size="sm" onClick={onFix}>
            {hold.fix}
          </Button>
        )}
      </div>
    </div>
  )
}
