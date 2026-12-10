import type { Schemas } from '@/api/client'
import { useModels } from '@/api/queries'
import { t } from '@/i18n'
import { useRuntimeLookup, type AgentRuntime } from '@/lib/runtime'

type Run = Schemas['Run']
type Selection = Schemas['RunSelection']

// Why a run failed, in words. The runtime_* failures name the runtime that failed (runtimeName; "the runtime" when it isn't known).
export function runErrorText(code: string | null, runtimeName: string | null = null): string {
  if (!code) return t.errors.unknown
  const named = (t.chat.runtimeError as Record<string, ((name: string | null) => string) | undefined>)[code]
  if (named) return named(runtimeName)
  return (t.chat.runError as Record<string, string | undefined>)[code] ?? t.common.unknown(code)
}

// The name of the runtime a run's failure is about: the one the turn was handed to (Run.selection), otherwise the given one (the Agent's
// now, for a turn that failed before it began), otherwise none.
export function useRunRuntimeName(fallback?: AgentRuntime | null) {
  const lookup = useRuntimeLookup()
  return (run: Pick<Run, 'selection'>) => {
    const id = run.selection?.runtime ?? fallback
    return id ? lookup.name(id) : null
  }
}

// The model a run was handed (Run.selection) as a person picks it: its name in the catalog (modelName; its id while the catalog isn't read
// or no longer has it), with the thinking level when the Agent chose one.
export function runModelLabel(selection: Selection, modelName: string | null = null): string {
  const name = modelName ?? selection.modelId
  const level = selection.thinkingLevel
  return level && level !== 'off' ? t.chat.modelAtLevel(name, t.config.basic.thinking.levels[level] ?? level) : name
}

// The catalog's name of the model a failed run was handed, when its runtime didn't offer the model (model_not_listed), for naming it in the
// failure. The provider's models are read only for such a run; null until they are, or when the catalog doesn't have the model.
export function useRunModelName(run: Pick<Run, 'status' | 'errorCode' | 'selection'>): string | null {
  const selection = run.status === 'failed' && run.errorCode === 'model_not_listed' ? run.selection : null
  const models = useModels(selection?.provider ?? null)
  return (selection && models.data?.models.find((model) => model.id === selection.modelId)?.name) || null
}

// Turns voided while still queued that never ran (withdrawn, all messages turned into interrupts, messages already read or cancelled, a
// follow-up after background work that went into a reply starting at the same moment): hidden in the conversation flow, shown as usual
// in the run record.
const VOIDED: ReadonlySet<Run['endReason']> = new Set(['user_cancelled', 'merged_into_interrupt', 'no_pending_messages', 'merged_into_reply'])
export const isVoidedRun = (run: Run) => VOIDED.has(run.endReason)

// Status text of a reply. A completed reply shows no status. modelName is the catalog's name of the run's model (useRunModelName).
export function runStatusText(run: Run, runtimeName: string | null = null, modelName: string | null = null): string | null {
  switch (run.status) {
    case 'queued':
      return t.chat.queuedTag
    case 'starting':
      return run.phase ? (t.chat.status[run.phase] ?? t.common.unknown(run.phase)) : t.chat.status.starting
    case 'running':
    case 'aborting':
      return t.chat.status[run.status]
    case 'completed':
      return null
    case 'failed': {
      // A model the runtime doesn't offer is named in one sentence with where to choose another; the server's message (in English, with the
      // CLI's own answer) stays in the run record.
      if (run.errorCode === 'model_not_listed' && run.selection) {
        return t.chat.failure(t.chat.modelNotOffered(runtimeName, runModelLabel(run.selection, modelName)), null)
      }
      return t.chat.failure(runErrorText(run.errorCode, runtimeName), run.errorMessage)
    }
    case 'interrupted':
      return run.endReason ? (t.chat.status[run.endReason] ?? t.common.unknown(run.endReason)) : t.chat.status.user_interrupt
    default:
      return t.common.unknown(String(run.status))
  }
}

// Phase text of a run in progress, used for the busy hint above the input box.
export function runPhaseText(run: Run): string {
  if (run.status === 'starting') return run.phase ? (t.chat.status[run.phase] ?? t.common.unknown(run.phase)) : t.chat.status.starting
  if (run.status === 'running' || run.status === 'aborting') return t.chat.status[run.status]
  return runStatusText(run) ?? ''
}
