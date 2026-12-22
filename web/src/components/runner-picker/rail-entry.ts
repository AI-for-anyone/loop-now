import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { formatQuotaPercent, primaryQuotaWindow, quotaLevel } from '@/lib/quota'
import type { RuntimeDefinition, RuntimeProblem, RuntimeReadiness } from '@/lib/runtime'
import type { RunnerHold } from './run-hold'

// One runtime in the picker's rail: its definition, whether it can run here, the version found on this computer, optional plan quota,
// and, when it is ready here but can't run the Agent as it is set up, why (greyed in the rail).
export interface RailEntry {
  definition: RuntimeDefinition
  readiness: RuntimeReadiness
  version: string | null
  hold?: RunnerHold | null
  quota?: Schemas['RuntimeQuota'] | null
}

// The short stamp for a runtime that can't run here. A command a person added whose program isn't found was never "installed" by
// anyone: it says the program can't be found.
export function problemStamp(definition: RuntimeDefinition, problem: RuntimeProblem) {
  const copy = t.runtime.picker
  return definition.acpCommandId && problem === 'not_found' ? copy.addedNotFound : copy.problem[problem]
}

export function quotaLabelForWindow(window: Schemas['RuntimeQuotaWindow']): string {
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
  if (level === 'empty') return qCopy.empty(base)
  if (level === 'low') return qCopy.low(base)
  return base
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
  if (primary) return quotaLabelForWindow(primary)
  return copy.ready
}
