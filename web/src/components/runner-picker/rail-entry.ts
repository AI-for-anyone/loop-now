import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { formatQuotaPercent, primaryQuotaWindow, quotaLevel } from '@/lib/quota'
import type { RuntimeDefinition, RuntimeProblem, RuntimeReadiness } from '@/lib/runtime'
import type { RunnerHold } from './run-hold'

// One runtime in the picker's rail: its definition, whether it can run here, the version found on this computer, what its plan has
// left (with its age when that is not current), and, when it is ready here but can't run the Agent as it is set up, why (greyed in
// the rail).
export interface RailEntry {
  definition: RuntimeDefinition
  readiness: RuntimeReadiness
  version: string | null
  hold?: RunnerHold | null
  quota?: Schemas['RuntimeQuota'] | null
  quotaAge?: string | null
}

// The short stamp for a runtime that can't run here. A command a person added whose program isn't found was never "installed" by
// anyone: it says the program can't be found.
export function problemStamp(definition: RuntimeDefinition, problem: RuntimeProblem) {
  const copy = t.runtime.picker
  return definition.acpCommandId && problem === 'not_found' ? copy.addedNotFound : copy.problem[problem]
}

// What a window has left: full is everything there is to say; short fits the rail, where the icon says low or out when the age needs the
// room.
export function quotaLabels(window: Schemas['RuntimeQuotaWindow'], age: string | null | undefined): { short: string; full: string } {
  const qCopy = t.runtime.picker.quota
  const pct = formatQuotaPercent(window.remainingPercent)
  const base =
    window.period === 'week'
      ? qCopy.week(pct)
      : window.period === 'five_hours'
        ? qCopy.fiveHours(pct)
        : window.period === 'month'
          ? qCopy.month(pct)
          : qCopy.other(pct)
  const level = quotaLevel(window.remainingPercent)
  const marked = level === 'empty' ? qCopy.empty(base) : level === 'low' ? qCopy.low(base) : base
  return age ? { short: qCopy.aged(base, age), full: qCopy.aged(marked, age) } : { short: marked, full: marked }
}

// What a screen reader hears of a runtime's state.
export function stateText(entry: RailEntry) {
  const copy = t.runtime.picker
  const { readiness, definition } = entry
  if (readiness.state === 'problem') return problemStamp(definition, readiness.problem)
  if (entry.hold) return entry.hold.stamp
  if (readiness.state === 'checking') return copy.checking
  if (readiness.state === 'unknown') return copy.unknown
  const primary = primaryQuotaWindow(entry.quota)
  if (primary) return quotaLabels(primary, entry.quotaAge).full
  return copy.ready
}
