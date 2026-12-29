import type { Schemas } from '@/api/client'

export type ServiceTier = Schemas['CodexServiceTier']
type SpeedModel = Pick<Schemas['Model'], 'serviceTiers' | 'defaultServiceTier'>

// Pi's provider for a ChatGPT subscription. Its models list no speeds, so the person picks from all of them, and none chosen is Standard
// (contract Agent.serviceTier).
export const PI_CODEX_PROVIDER = 'openai-codex'
// The Codex CLI's provider: its models list their speeds, and none chosen follows the person's own Codex settings.
export const CODEX_CLI_PROVIDER = 'codex-cli'

// The speeds a person can choose for a model that lists its own (the Codex CLI's): Standard, which is always there and not listed, then the
// faster ones in the order the CLI gives. Empty for a model without speeds.
export function speedChoices(model: SpeedModel | null | undefined): readonly ServiceTier[] {
  const faster = model?.serviceTiers ?? []
  return faster.length > 0 ? ['default', ...faster.map((tier) => tier.id)] : []
}

// The speed the next message runs at: the Agent's own choice, or the one of the person's Codex settings; null for a model without speeds.
export function speedInEffect(tier: ServiceTier | null | undefined, model: SpeedModel | null | undefined): ServiceTier | null {
  return speedChoices(model).length > 0 ? (tier ?? model?.defaultServiceTier ?? 'default') : null
}

export const hasFast = (model: SpeedModel | null | undefined): boolean => speedChoices(model).includes('priority')

// The speed an Agent keeps when its model changes from one provider's to another: only within the same provider, and only one the new model
// has (Standard is always there). Otherwise none is chosen, which the server needs to be told together with the model.
export function keptTier(tier: ServiceTier | null | undefined, from: string | undefined, to: string, model: SpeedModel | null | undefined): ServiceTier | null {
  if (!tier || from !== to) return null
  return to === PI_CODEX_PROVIDER || tier === 'default' || speedChoices(model).includes(tier) ? tier : null
}

// The Agent's choice as the config form holds it. On Pi's provider an explicit Standard is the same as none chosen; for the Codex CLI it
// is a choice of its own.
export const chosenTier = (agent: Pick<Schemas['Agent'], 'model' | 'serviceTier'>): ServiceTier | null =>
  agent.model.provider === PI_CODEX_PROVIDER && agent.serviceTier === 'default' ? null : (agent.serviceTier ?? null)
