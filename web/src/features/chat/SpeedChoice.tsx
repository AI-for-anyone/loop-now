import { useId } from 'react'
import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { speedChoices, type ServiceTier } from '@/lib/service-tier'
import { cn } from '@/lib/utils'

// The speed at the foot of the thinking menu: one segmented row over the full width with the speed in effect marked, and under it what the
// CLI itself says about the faster ones, named so that it is not read as a description of the marked one.
export function SpeedChoice({ model, value, onChoose }: { model: Schemas['Model']; value: ServiceTier | null; onChoose: (tier: ServiceTier) => void }) {
  const labelId = useId()
  const names = t.config.basic.serviceTier.levels
  return (
    <div className="shrink-0 px-2.5 pt-2 pb-2.5">
      <span id={labelId} className="block pb-1.5 text-[11px] font-semibold text-ink-500">
        {t.runtime.picker.menus.speedTitle}
      </span>
      <div role="radiogroup" aria-labelledby={labelId} className="grid h-7 auto-cols-fr grid-flow-col gap-0.5 rounded-[8px] border border-hairline bg-segment-track p-[2px]">
        {speedChoices(model).map((tier) => (
          <button
            key={tier}
            type="button"
            role="radio"
            aria-checked={tier === value}
            onClick={() => onChoose(tier)}
            className={cn(
              'min-w-0 cursor-pointer rounded-[5px] px-1 text-[12px] leading-none font-medium text-ink-500 transition-colors outline-none hover:text-ink focus-visible:shadow-focus',
              tier === value && 'bg-segment-active text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08),0_0_0_1px_var(--hairline)]',
            )}
          >
            {names[tier]}
          </button>
        ))}
      </div>
      {model.serviceTiers?.map((tier) =>
        tier.description ? (
          <p key={tier.id} data-speed-note className="pt-1.5 text-[11px] leading-snug text-ink-500">
            {t.runtime.picker.menus.speedNote(names[tier.id], tier.description)}
          </p>
        ) : null,
      )}
    </div>
  )
}
