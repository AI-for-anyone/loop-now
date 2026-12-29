import { useId } from 'react'
import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { speedChoices, type ServiceTier } from '@/lib/service-tier'
import { cn } from '@/lib/utils'

// The speed at the foot of the thinking menu: one segmented row over the full width with the speed in effect marked, and under it, in
// one line, what the CLI itself says about Fast (or Ultrafast while that is marked), named so that it is not read as a description of
// Standard. Each speed has its own words as a tooltip.
export function SpeedChoice({ model, value, onChoose }: { model: Schemas['Model']; value: ServiceTier | null; onChoose: (tier: ServiceTier) => void }) {
  const labelId = useId()
  const names = t.config.basic.serviceTier.levels
  const words = (tier: ServiceTier) => model.serviceTiers?.find((candidate) => candidate.id === tier)?.description ?? undefined
  const noted = value === 'ultrafast' ? 'ultrafast' : 'priority'
  const note = words(noted)
  return (
    <div className="shrink-0 px-2.5 pt-2 pb-2.5">
      <span id={labelId} className="block pb-1.5 text-[11px] font-semibold text-ink-500">
        {t.runtime.picker.menus.speedTitle}
      </span>
      <div role="radiogroup" aria-labelledby={labelId} className="flex h-7 gap-0.5 rounded-[8px] border border-hairline bg-segment-track p-[2px]">
        {speedChoices(model).map((tier) => (
          <button
            key={tier}
            type="button"
            role="radio"
            aria-checked={tier === value}
            title={words(tier)}
            onClick={() => onChoose(tier)}
            className={cn(
              'min-w-0 flex-auto cursor-pointer rounded-[5px] px-1 text-[12px] leading-none font-medium text-ink-500 transition-colors outline-none hover:text-ink focus-visible:shadow-focus',
              tier === value && 'bg-segment-active text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08),0_0_0_1px_var(--hairline)]',
            )}
          >
            {names[tier]}
          </button>
        ))}
      </div>
      {note && (
        <p data-speed-note className="pt-1.5 text-[11px] leading-snug text-ink-500">
          {t.runtime.picker.menus.speedNote(names[noted], note)}
        </p>
      )}
    </div>
  )
}
