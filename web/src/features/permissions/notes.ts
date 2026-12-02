import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { asksByOwnRules, effectiveMode } from '@/lib/permissions'

type Mode = Schemas['PermissionMode']
type Runtime = Pick<Schemas['RuntimeDefinition'], 'id' | 'name' | 'capabilities'>

// What a mode means, said for the runtime when it has words of its own for it: Pi's Auto is Loop Now's rules and a short check by the
// Agent's own model, not a review of the CLI's own.
export function modeHint(mode: Mode, runtime?: Pick<Schemas['RuntimeDefinition'], 'id'>): string {
  return (mode === 'auto' && runtime && t.permissions.autoByRuntime[runtime.id]) || t.permissions.modes[mode].hint
}

// The notes on the chosen mode for this runtime: a runtime with only Full access offers nothing else; a runtime without the mode runs it as
// Supervised; one that asks by its own rules lets some actions through without asking; and with the person's own configuration on, what
// the approvals do not cover there (the Pi extensions the person installed).
export function modeNotes(mode: Mode, runtime: Runtime | undefined, ownConfig = false): string[] {
  if (!runtime) return []
  const asks = effectiveMode(mode, runtime) !== 'full'
  return [
    !runtime.capabilities.permissionModes.includes('supervised')
      ? t.permissions.onlyFull(runtime.name)
      : effectiveMode(mode, runtime) !== mode
        ? t.permissions.fallback(runtime.name, t.permissions.modes[mode].name)
        : null,
    asksByOwnRules(mode, runtime) ? t.permissions.ownRules(runtime.name) : null,
    ownConfig && asks && runtime.capabilities.localConfig ? (t.permissions.ownConfigByRuntime[runtime.id] ?? null) : null,
  ].filter((line): line is string => line !== null)
}
