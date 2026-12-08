import { useMemo } from 'react'
import type { Schemas } from '@/api/client'
import { useRuntimeDefinitions } from '@/api/queries'
import { t } from '@/i18n'

export type AgentRuntime = Schemas['AgentRuntime']
export type RuntimeDefinition = Schemas['RuntimeDefinition']

// The runtimes that come with the server. Any other id is a runtime a person added (a local ACP command, contract AgentRuntime),
// known only by what GET /runtime-definitions says about it. scripts/check-runtime-ids.mjs reads the ids from this list.
export const BUILT_IN_RUNTIMES = ['pi', 'claude-code', 'codex', 'grok', 'antigravity'] as const
export type BuiltInRuntime = (typeof BUILT_IN_RUNTIMES)[number]

// The console's one place that knows runtimes by id. Everything else asks this lookup for a runtime's name or capabilities (GET
// /runtime-definitions) instead of comparing runtime ids, so adding a runtime adds no branches to the console;
// scripts/check-runtime-ids.mjs enforces it.
export interface RuntimeLookup {
  // Every definition, in the server's order (the default runtime first).
  all: readonly RuntimeDefinition[]
  // The definition of a runtime; undefined while the definitions are being read, when they cannot be read, or for an id the server
  // does not define.
  get: (id: AgentRuntime | null | undefined) => RuntimeDefinition | undefined
  // The runtime that runs a model provider (contract RuntimeDefinition): the one that lists it, otherwise the default runtime.
  forProvider: (providerId: string) => RuntimeDefinition | undefined
  // The product name, shown as is in every language; the id until the definitions have been read.
  name: (id: AgentRuntime) => string
  // Why the definitions could not be read; null when they could, or are still being read.
  error: unknown
}

export function runtimeLookup(definitions: readonly RuntimeDefinition[] | undefined, error: unknown = null): RuntimeLookup {
  const list = definitions ?? []
  const get = (id: AgentRuntime | null | undefined) => (id == null ? undefined : list.find((definition) => definition.id === id))
  return {
    all: list,
    get,
    forProvider: (providerId) => list.find((definition) => definition.providers.includes(providerId)) ?? list.find((definition) => definition.isDefault),
    name: (id) => get(id)?.name ?? id,
    error,
  }
}

export function useRuntimeLookup(): RuntimeLookup {
  const { data, error } = useRuntimeDefinitions()
  return useMemo(() => runtimeLookup(data?.runtimes, error), [data, error])
}

// models_unread: the CLI can't tell whether it is logged in and lists no models, which nearly always means it isn't logged in.
export type RuntimeProblem = 'not_found' | 'version_failed' | 'version_unsupported' | 'unavailable' | 'logged_out' | 'models_unread'

// Why a runtime cannot be used on this machine: not found, version unreadable, older than the runtime supports, not logged in. An
// undeterminable login state (unknown) does not count while the runtime lists models (if a run fails, the server reports the error as it
// is); with none to choose (modelCount 0, from the catalog) it is models_unread. modelCount is undefined while the catalog is not read.
export function runtimeProblem(status: Schemas['RuntimeStatus'] | undefined, modelCount?: number): RuntimeProblem | null {
  if (!status) return null
  if (!status.available) return status.unavailableReason ?? 'unavailable'
  if (status.login?.state === 'logged_out') return 'logged_out'
  return status.login?.state !== 'logged_in' && modelCount === 0 ? 'models_unread' : null
}

// How many models the catalog (GET /model-providers) has for a runtime, over all its providers; undefined while the catalog is not read.
export function runtimeModelCount(providers: readonly Schemas['ModelProvider'][] | undefined, definition: Pick<RuntimeDefinition, 'id'>): number | undefined {
  return providers?.filter((provider) => provider.runtime === definition.id).reduce((sum, provider) => sum + provider.modelCount, 0)
}

// What is wrong and how to fix it: the runtime's own wording when the copy has one (its command, how to log in), otherwise the wording
// for any runtime. A CLI that is too old is said with the version it needs (minVersion) and the one found (version, from GET /runtimes).
export function runtimeProblemText(runtime: Pick<RuntimeDefinition, 'id' | 'name' | 'minVersion'>, problem: RuntimeProblem, version: string | null = null): string {
  const copy = t.runtime.status
  if (problem === 'version_unsupported') return copy.versionUnsupported(runtime.name, runtime.minVersion, version)
  return copy.problemsByRuntime[runtime.id]?.[problem] ?? copy.problems[problem](runtime.name)
}

// Whether a runtime can run an Agent on this computer right now, for the runner picker: as GET /runtimes reports it, checking while that
// is being read, unknown when it cannot be read, and otherwise ready or one of the problems above (an undeterminable login state counts
// as ready while the runtime lists models, as in runtimeProblem).
export type RuntimeReadiness = { state: 'ready' } | { state: 'checking' } | { state: 'unknown' } | { state: 'problem'; problem: RuntimeProblem }

export interface RuntimeStatusRead {
  status: Schemas['RuntimeStatus'] | undefined
  checking: boolean
  failed: boolean
  // The runtime's models in the catalog (runtimeModelCount); undefined while the catalog is not read.
  modelCount?: number
}

export function runtimeReadiness(read: RuntimeStatusRead): RuntimeReadiness {
  if (read.status) {
    const problem = runtimeProblem(read.status, read.modelCount)
    return problem ? { state: 'problem', problem } : { state: 'ready' }
  }
  return read.checking ? { state: 'checking' } : { state: 'unknown' }
}

// The status of one runtime in GET /runtimes.
export const statusOf = (statuses: readonly Schemas['RuntimeStatus'][] | undefined, definition: RuntimeDefinition) => statuses?.find((status) => status.id === definition.id)

// Only a known problem keeps a runtime from being chosen: while its status is being read, or when it cannot be read, the choice is left to
// the person, and a run that fails says why.
export const canRun = (readiness: RuntimeReadiness) => readiness.state !== 'problem'

// How far a problem is from a runtime that runs: a login is one command away, a broken or old CLI needs installing again, a missing one
// installing and then a login.
const problemRank: Record<RuntimeProblem, number> = { logged_out: 0, models_unread: 0, version_unsupported: 1, version_failed: 1, unavailable: 1, not_found: 2 }

// The order of the picker's runtime rail, closest to usable first: those that can run, those being checked, then those with a problem,
// not logged in before broken or too old before not installed. Within each group, the server's order. The picker looks at the first one
// when nothing is chosen, so a missing CLI is not looked at while another one is installed.
export function railOrder(definitions: readonly RuntimeDefinition[], readiness: (definition: RuntimeDefinition) => RuntimeReadiness): RuntimeDefinition[] {
  const rank = (definition: RuntimeDefinition) => {
    const state = readiness(definition)
    return state.state === 'ready' ? 0 : state.state === 'problem' ? 2 + problemRank[state.problem] : 1
  }
  return definitions.map((definition, index) => ({ definition, index, rank: rank(definition) })).sort((a, b) => a.rank - b.rank || a.index - b.index).map(({ definition }) => definition)
}

// The product shape each built-in runtime shows inside its ink frame: Claude's burst for Claude Code, OpenAI's knot for Codex, Grok's
// mark, Google Antigravity's arch, Pi's pixel mark — drawn as one-color silhouettes by components/runner-picker/RuntimeMark.tsx from the
// official files in src/assets/runtime-logos. Any other runtime (a local ACP command a person added) shows its initial in the same frame.
export type RuntimeLogo = 'claude' | 'openai' | 'grok' | 'antigravity' | 'pi'
const logos: Record<BuiltInRuntime, RuntimeLogo> = { 'claude-code': 'claude', codex: 'openai', grok: 'grok', antigravity: 'antigravity', pi: 'pi' }

export const runtimeLogo = (id: AgentRuntime): RuntimeLogo | null => (Object.hasOwn(logos, id) ? logos[id as BuiltInRuntime] : null)

// The first run (features/onboarding) offers these runtimes first, in this order: most people starting out have a Claude or a
// ChatGPT subscription, which is what Claude Code and Codex log in with. The others follow in the server's order, folded into one
// row while they are not installed.
const FIRST_RUN_RUNTIMES: readonly BuiltInRuntime[] = ['claude-code', 'codex']

export const firstRunFeatured = (definition: Pick<RuntimeDefinition, 'id'>): boolean => FIRST_RUN_RUNTIMES.some((id) => id === definition.id)

export function firstRunOrder(definitions: readonly RuntimeDefinition[]): RuntimeDefinition[] {
  const rank = (definition: RuntimeDefinition) => {
    const index = FIRST_RUN_RUNTIMES.findIndex((id) => id === definition.id)
    return index < 0 ? FIRST_RUN_RUNTIMES.length : index
  }
  return definitions.map((definition, index) => ({ definition, index })).sort((a, b) => rank(a.definition) - rank(b.definition) || a.index - b.index).map(({ definition }) => definition)
}

// The model the first run starts the Guide on, when the runtime lists it: a capable model that is not the most expensive one. Any
// other runtime starts on the first model it lists; the person can change it in the composer before sending.
const FIRST_RUN_MODELS: Partial<Record<BuiltInRuntime, string>> = { 'claude-code': 'sonnet' }

export function firstRunModel(definition: Pick<RuntimeDefinition, 'id'>, models: readonly Pick<Schemas['Model'], 'id'>[]): string | null {
  const preferred = Object.hasOwn(FIRST_RUN_MODELS, definition.id) ? FIRST_RUN_MODELS[definition.id as BuiltInRuntime] : undefined
  return models.find((model) => model.id === preferred)?.id ?? models[0]?.id ?? null
}
