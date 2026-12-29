import { useQueryClient } from '@tanstack/react-query'
import type { Schemas } from '@/api/client'
import { keys, modelsQuery, useModels, useUpdateAgent } from '@/api/queries'
import { CODEX_CLI_PROVIDER, hasFast, speedInEffect, type ServiceTier } from '@/lib/service-tier'
import { useSavedNotice } from './use-saved-notice'

// /fast in the input box: it changes the Agent's speed and sends nothing.
export interface FastCommand {
  // The model has Fast, as far as its list has been read: the "/" menu lists the command.
  listed: boolean
  // The same, reading the model list first when it has not been read yet.
  available: () => Promise<boolean>
  // Set Fast (true) or Standard (false), or switch between the two (null).
  run: (on: boolean | null) => Promise<void>
}

export function useFastCommand(agent: Schemas['Agent']): { command: FastCommand; speed: ServiceTier | null; saved: boolean } {
  const client = useQueryClient()
  const update = useUpdateAgent(agent.id)
  const [saved, showSaved] = useSavedNotice()
  const { provider, modelId } = agent.model
  const find = (list: Schemas['ModelList'] | undefined) => list?.models.find((model) => model.id === modelId)
  const model = find(useModels(provider).data)
  const readModel = async () => find(await client.ensureQueryData(modelsQuery(provider)))
  const command: FastCommand = {
    listed: hasFast(model),
    available: async () => {
      try {
        return hasFast(model ?? (await readModel()))
      } catch (error) {
        // Codex's models can't be read: say so instead of sending the command to the model as a message. Any other CLI may have a
        // /fast of its own.
        if (provider === CODEX_CLI_PROVIDER) throw error
        return false
      }
    },
    run: async (on) => {
      const current = client.getQueryData<Schemas['Agent']>(keys.agent(agent.id)) ?? agent
      const fast = on ?? speedInEffect(current.serviceTier, model ?? (await readModel())) !== 'priority'
      const next = await update.mutateAsync({ serviceTier: fast ? 'priority' : 'default' })
      client.setQueryData(keys.agent(agent.id), next)
      showSaved()
    },
  }
  return { command, speed: speedInEffect(agent.serviceTier, model), saved }
}

// What /fast is given: nothing switches, on and off set it; anything else is not understood (undefined). null when the text is not /fast.
export function parseFast(text: string): { on: boolean | null | undefined } | null {
  const match = /^\/fast(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return null
  const given = (match[1] ?? '').toLowerCase()
  return { on: given === '' ? null : given === 'on' ? true : given === 'off' ? false : undefined }
}
