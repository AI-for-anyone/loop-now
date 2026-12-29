import { useId } from 'react'
import type { Schemas } from '@/api/client'
import { FieldError } from '@/components/ErrorAlert'
import { Label } from '@/components/ui/label'
import { t } from '@/i18n'
import { selectClass } from '@/lib/field'
import { speedChoices, type ServiceTier } from '@/lib/service-tier'

// Pi's Codex provider lists no speeds of its own: all of them are offered.
const piTiers = ['default', 'priority', 'ultrafast'] satisfies ServiceTier[]
const NONE = 'none'

// The speed of an Agent on Codex. A model that lists its speeds (the Codex CLI's) offers those, after "Default", which follows the
// person's own Codex settings and names the speed they give. On Pi's Codex provider none chosen is Standard, so there Standard is null.
export function CodexServiceTierPicker({ value, onChange, model, error }: {
  value: ServiceTier | null
  onChange: (value: ServiceTier | null) => void
  model?: Schemas['Model']
  error?: string
}) {
  const id = useId()
  const copy = t.config.basic.serviceTier
  const listed = speedChoices(model)
  const own = listed.length > 0
  // A speed the model no longer lists still shows as what it is.
  const tiers = !own ? piTiers : value && !listed.includes(value) ? [...listed, value] : listed
  return <div className="grid content-start gap-1.5">
    <Label htmlFor={id}>{copy.title}</Label>
    <select id={id} className={selectClass} value={value ?? (own ? NONE : 'default')} aria-describedby={`${id}-help`} aria-invalid={error ? true : undefined} onChange={event => {
      const next = tiers.find(tier => tier === event.target.value) ?? null
      onChange(!own && next === 'default' ? null : next)
    }}>
      {own && <option value={NONE}>{t.config.basic.thinking.defaultWithLevel(copy.levels[model?.defaultServiceTier ?? 'default'])}</option>}
      {tiers.map(tier => <option key={tier} value={tier}>{copy.levels[tier]}</option>)}
    </select>
    <p id={`${id}-help`} className="text-xs text-ink-500">{own ? copy.ownHelp : copy.help}</p>
    <FieldError message={error} />
  </div>
}
