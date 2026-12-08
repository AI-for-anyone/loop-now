import type { Schemas } from '@/api/client'
import { useModelsOf } from '@/api/queries'
import { callFigures, latestCall, type CallFigures } from './call-stats'

// The call figures with the model list's windows of the models the calls used (the latest call's and the one the context
// comes from), for calls whose CLI states no window.
export function useCallFigures(stats: Schemas['CallStats'] | undefined, replyEnded: boolean): CallFigures {
  const used = [latestCall(stats?.calls ?? []), stats?.lastContextCall ?? null]
  const providers = [...new Set(used.flatMap((call) => (call?.provider ? [call.provider] : [])))]
  const lists = useModelsOf(providers)
  return callFigures(stats, replyEnded, (provider, modelId) => lists[providers.indexOf(provider)]?.data?.models.find((model) => model.id === modelId)?.contextWindow)
}
