import { useId, useState } from 'react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { useQueryClient } from '@tanstack/react-query'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { AgentAvatar } from '@/components/AgentAvatar'
import { ErrorAlert, FieldError } from '@/components/ErrorAlert'
import { IdField } from '@/components/IdField'
import { RunnerPicker } from '@/components/runner-picker/RunnerPicker'
import { RuntimeMark } from '@/components/runner-picker/RuntimeMark'
import { runnerHold } from '@/components/runner-picker/run-hold'
import { inSections } from '@/components/runner-picker/runner-rows'
import { CodexServiceTierPicker } from '@/components/CodexServiceTierPicker'
import type { Schemas } from '@/api/client'
import { invalidateModelCatalog, useModelProviders, useModels, useUpdateAgent } from '@/api/queries'
import { t } from '@/i18n'
import { agentNameError, describeError, fieldMessages, isAgentNameConflict, isModelField, unmatchedFieldError } from '@/lib/errors'
import { nameRuleError } from '@/lib/names'
import { useRuntimeLookup, type AgentRuntime } from '@/lib/runtime'
import { chosenTier, keptTier, PI_CODEX_PROVIDER, speedChoices, speedInEffect } from '@/lib/service-tier'
import { choosableLevels } from '@/lib/thinking'
import { cn } from '@/lib/utils'
import { useChangeAvatar } from '@/features/avatar/context'
import { RuntimeDifferences } from './RuntimeNotes'
import { runBlock } from '@/lib/permissions'
import { Section } from './Section'
import { useDirtyForm } from '@/features/prompts/draft-navigation'

type ModelRef = Schemas['ModelRef']

const sameModel = (a: ModelRef | null, b: ModelRef | null) => a?.provider === b?.provider && a?.modelId === b?.modelId

export function BasicSection({ agent, busy }: { agent: Schemas['Agent']; busy: boolean }) {
  const update = useUpdateAgent(agent.id)
  const changeAvatar = useChangeAvatar()
  const client = useQueryClient()
  const providers = useModelProviders()
  const runtimes = useRuntimeLookup()
  const serverTier = chosenTier(agent)
  const [name, setName] = useState(agent.name)
  const [model, setModel] = useState<ModelRef | null>(agent.model)
  const [thinkingLevel, setThinkingLevel] = useState<Schemas['ThinkingLevel'] | null>(agent.thinkingLevel ?? null)
  const [serviceTier, setServiceTier] = useState<Schemas['CodexServiceTier'] | null>(serverTier)
  const [pickerOpen, setPickerOpen] = useState(false)
  // A runtime that only runs in Full access, whose switch the person confirmed in the picker: its models can be chosen, and Save sends
  // Full access with the model.
  const [fullFor, setFullFor] = useState<AgentRuntime | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [nameRule, setNameRule] = useState<string | undefined>(undefined)
  const runnerLabel = useId()
  const summaryId = useId()

  // The server values the form is based on. When the server refreshes with new values, fields the person hasn't edited follow the
  // latest values, and edited fields keep the person's input.
  const [base, setBase] = useState({ name: agent.name, model: agent.model, thinkingLevel: agent.thinkingLevel ?? null, serviceTier: serverTier })
  const [serverUpdated, setServerUpdated] = useState(false)
  if (agent.name !== base.name || !sameModel(agent.model, base.model) || (agent.thinkingLevel ?? null) !== base.thinkingLevel || serverTier !== base.serviceTier) {
    const edited = { name: name !== base.name, model: !sameModel(model, base.model), thinkingLevel: thinkingLevel !== base.thinkingLevel, serviceTier: serviceTier !== base.serviceTier }
    if (!edited.name) setName(agent.name)
    if (!edited.model) setModel(agent.model)
    if (!edited.thinkingLevel && !edited.model) setThinkingLevel(agent.thinkingLevel ?? null)
    if (!edited.serviceTier && !edited.model) setServiceTier(serverTier)
    // Another provider's speeds are not this one's: an edited speed does not outlive a provider changed elsewhere.
    if (!edited.model && agent.model.provider !== base.model.provider) setServiceTier(serverTier)
    // With unsaved edits, show a notice when the server brings a value that differs from the form (someone elsewhere changed a field
    // not edited here, or changed an edited field to some other value);
    // after saving our own edits the server's values match the form, so no notice.
    const unsaved = edited.name || edited.model || edited.thinkingLevel || edited.serviceTier
    const differs =
      (agent.name !== base.name && agent.name !== name) ||
      (!sameModel(agent.model, base.model) && !sameModel(agent.model, model)) ||
      ((agent.thinkingLevel ?? null) !== base.thinkingLevel && (agent.thinkingLevel ?? null) !== thinkingLevel) ||
      (serverTier !== base.serviceTier && serverTier !== serviceTier)
    if (unsaved && differs) setServerUpdated(true)
    setBase({ name: agent.name, model: agent.model, thinkingLevel: agent.thinkingLevel ?? null, serviceTier: serverTier })
  }

  const modelChanged = !sameModel(model, agent.model)
  const thinkingChanged = thinkingLevel !== (agent.thinkingLevel ?? null)
  const tierChanged = serviceTier !== serverTier
  const dirty = name !== agent.name || modelChanged || thinkingChanged || tierChanged
  useDirtyForm('basic', dirty)

  const currentProvider = model ? providers.data?.providers.find((provider) => provider.id === model.provider) : undefined
  // The runtime is determined by the model provider: the catalog says which runtime runs it; without the catalog, the runtime definitions
  // do. Saving a provider of another runtime switches the runtime from the next message, and the conversation goes with it.
  const nextRuntime = model ? (currentProvider?.runtime ?? runtimes.forProvider(model.provider)?.id ?? agent.runtime) : agent.runtime
  const activeRuntime = runtimes.get(nextRuntime)
  // The chosen model's runtime needs Full access, which this Agent doesn't have: Save switches it too (possible only once confirmed).
  const savesFull = modelChanged && activeRuntime !== undefined && runBlock(agent, activeRuntime) === 'full_access_only'

  // Read the active provider's models (shares RunnerPicker's query cache) so the compact summary row shows the model name,
  // resolved default thinking level, and any catalog/availability warnings even while the popover is closed.
  const providerListed = model !== null && (providers.data === undefined || currentProvider !== undefined)
  const providerModels = useModels(model && providerListed ? model.provider : null)
  const chosenModel = model ? providerModels.data?.models.find((item) => item.id === model.modelId) : undefined

  // The default runtime (Pi) runs many providers, so the summary names the provider; any other runtime runs its own, named after it.
  const summaryLead = !activeRuntime || activeRuntime.isDefault ? (model?.provider ?? activeRuntime?.name ?? '') : activeRuntime.name
  const modelFull = model ? (chosenModel ? t.config.basic.modelOption(chosenModel.name, chosenModel.id) : model.modelId) : ''
  // Where the picker lists versions by name alone, so does the summary; the id is in the tooltip.
  const modelDisplay = chosenModel && inSections(providerModels.data?.models ?? []) ? chosenModel.name : modelFull
  const levels = choosableLevels(chosenModel)
  const thinkingSummary =
    !model || (chosenModel && levels.length === 0)
      ? null
      : thinkingLevel
        ? (t.config.basic.thinking.levels[thinkingLevel] ?? thinkingLevel)
        : chosenModel?.defaultThinkingLevel
          ? t.config.basic.thinking.defaultWithLevel(t.config.basic.thinking.levels[chosenModel.defaultThinkingLevel] ?? chosenModel.defaultThinkingLevel)
          : null
  // Pi's Codex provider offers every speed; the Codex CLI those the model lists.
  const hasSpeed = model?.provider === PI_CODEX_PROVIDER || speedChoices(chosenModel).length > 0
  const speedSummary = hasSpeed ? t.config.basic.serviceTier.levels[speedInEffect(serviceTier, chosenModel) ?? serviceTier ?? 'default'] : null

  const notInCatalog = Boolean(model && providers.data && (!currentProvider || (providerModels.data !== undefined && !chosenModel)))
  const catalogError = providers.isError ? providers.error : providerModels.isError ? providerModels.error : null

  const save = () => {
    setNotice(null)
    const ruleError = name !== agent.name ? nameRuleError(name) : undefined
    setNameRule(ruleError)
    if (ruleError) return
    void submit()
  }

  // Failures don't throw: the error shows in this section (field errors next to their inputs).
  const submit = async () => {
    const body: Schemas['AgentUpdate'] = {}
    if (name !== agent.name) body.name = name
    if (modelChanged && model) body.model = model
    if (savesFull) body.permissionMode = 'full'
    if (thinkingChanged) body.thinkingLevel = thinkingLevel
    if (tierChanged) body.serviceTier = serviceTier
    if (Object.keys(body).length === 0) return
    const saved = await update.mutateAsync(body).catch((error: unknown) => {
      // The chosen provider was rejected: the cached catalog may be stale, so refetch it.
      if (fieldMessages(error, (field) => field === 'model.provider')) void invalidateModelCatalog(client)
      return null
    })
    if (saved) {
      setServerUpdated(false)
      setFullFor(null)
      setNotice(busy ? t.config.savedWhileBusy : t.common.saved)
    }
  }

  const shownInline = (field: string) => field === 'name' || field === 'thinkingLevel' || field === 'serviceTier' || isModelField(field)
  const nameError = nameRule ?? agentNameError(update.error, agent.scope)
  const modelError = fieldMessages(update.error, isModelField)
  const thinkingError = fieldMessages(update.error, (field) => field === 'thinkingLevel')
  const modelInvalid = Boolean(modelError)

  return (
    <Section id="basic" title={t.config.basic.title}>
      {/* Changed in its dialog, at once: no part of what Save saves. */}
      {changeAvatar && (
        <div className="flex items-center gap-3">
          <AgentAvatar id={agent.id} size="lg" />
          <Button type="button" variant="secondary" size="sm" onClick={() => changeAvatar({ id: agent.id, name: agent.name })}>
            {t.avatar.change}
          </Button>
        </div>
      )}
      {/* Display name and internal ID share a row where the panel is wide enough for both, aligned to the top so field errors grow downward. */}
      <div className="flex flex-col gap-3 @[560px]:flex-row @[560px]:items-start">
        <div className="grid min-w-0 flex-1 content-start gap-1.5">
          <Label htmlFor="agent-name">{t.config.basic.name}</Label>
          <Input id="agent-name" aria-invalid={nameError ? true : undefined} value={name} onChange={(e) => setName(e.target.value)} />
          <FieldError message={nameError} />
        </div>
        <div className="min-w-0 @[560px]:w-[280px] @[560px]:shrink-0">
          <IdField label={t.config.basic.id} id={agent.id} />
        </div>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
        <span id={runnerLabel} className="text-[14px] leading-snug font-semibold text-ink">
          {t.runtime.picker.label}
        </span>
        <PopoverPrimitive.Root open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverPrimitive.Trigger asChild>
            <button
              type="button"
              aria-labelledby={`${runnerLabel} ${summaryId}`}
              aria-invalid={modelInvalid || undefined}
              className={cn(
                'group flex min-h-[52px] w-full cursor-pointer items-center gap-3 rounded-card border border-hairline bg-surface-control px-3.5 py-2 text-left transition-colors outline-none hover:border-hairline-strong hover:bg-surface-hover focus-visible:shadow-focus aria-expanded:border-ink aria-expanded:bg-surface-active/50 aria-invalid:border-red aria-invalid:ring-1 aria-invalid:ring-red',
              )}
            >
              {activeRuntime && <RuntimeMark runtime={activeRuntime} className="size-8 shrink-0" />}
              <span id={summaryId} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[14.5px]">
                <span className="font-semibold text-ink">{summaryLead}</span>
                {modelDisplay && (
                  <>
                    <span aria-hidden="true" className="text-ink-500">·</span>
                    <span title={modelFull} className="min-w-0 truncate font-mono text-[14px] text-ink">{modelDisplay}</span>
                  </>
                )}
                {thinkingSummary && (
                  <>
                    <span aria-hidden="true" className="text-ink-500">·</span>
                    <span className="text-[13px] text-ink-700">{thinkingSummary}</span>
                  </>
                )}
                {speedSummary && (
                  <>
                    <span aria-hidden="true" className="text-ink-500">·</span>
                    <span className="text-[13px] text-ink-700">{speedSummary}</span>
                  </>
                )}
              </span>
              <span className="ml-auto shrink-0 rounded-input border border-hairline-strong bg-surface-canvas px-2.5 py-1 text-[13px] font-medium text-ink group-hover:bg-surface-control">
                {t.config.basic.changeRunner}
              </span>
            </button>
          </PopoverPrimitive.Trigger>
          <PopoverPrimitive.Portal>
            <PopoverPrimitive.Content
              role="dialog"
              aria-label={t.runtime.picker.label}
              side="bottom"
              align="start"
              sideOffset={8}
              collisionPadding={12}
              className="runner-popover z-50 flex max-h-[calc(100dvh-80px)] sm:max-h-[min(480px,var(--radix-popover-content-available-height,calc(100dvh-140px)))] w-[min(calc(100vw-32px),max(680px,var(--radix-popover-trigger-width)))] flex-col overflow-hidden rounded-panel border border-hairline-strong bg-surface-elevated text-ink shadow-floating outline-none"
            >
              <div className="flex min-h-0 flex-1 flex-col">
                <RunnerPicker
                  variant="popover"
                  labelledBy={runnerLabel}
                  value={model}
                  thinkingLevel={thinkingLevel}
                  invalid={modelInvalid}
                  onChoose={(choice) => {
                    setServiceTier(keptTier(serviceTier, model?.provider, choice.model.provider, choice.listed))
                    setModel(choice.model)
                    setThinkingLevel(choice.thinkingLevel)
                  }}
                  onThinkingChange={setThinkingLevel}
                  // A runtime that can't run the Agent as it is set up is listed greyed with the reason: one that cannot ask (Pi) for an Agent
                  // that asks before it acts offers the switch to Full access, confirmed by a click; one that cannot work in the Agent's folder
                  // says where to change it.
                  hold={(definition) => {
                    const block = runBlock(agent, definition)
                    if (!block || (block === 'full_access_only' && fullFor === definition.id)) return null
                    return runnerHold(block, definition, agent.permissionMode)
                  }}
                  onFix={(definition) => setFullFor(definition.id)}
                />
              </div>
              <div className="flex shrink-0 items-center justify-end border-t border-hairline bg-surface-subtle/60 px-3 py-1.5">
                <Button type="button" size="sm" variant="secondary" onClick={() => setPickerOpen(false)}>
                  {t.config.basic.done}
                </Button>
              </div>
            </PopoverPrimitive.Content>
          </PopoverPrimitive.Portal>
        </PopoverPrimitive.Root>

        {savesFull && (
          <p role="note" className="text-[12.5px] font-medium text-pink-text">
            {t.runtime.picker.hold.savesFull}
          </p>
        )}
        {!pickerOpen && notInCatalog && model && (
          <p role="note" className="text-[12.5px] font-medium text-ink-700">
            {t.runtime.picker.notInCatalog(`${model.provider} / ${model.modelId}`)}
          </p>
        )}
        {!pickerOpen && catalogError && model && (
          <div className="grid gap-0.5 text-[12.5px] text-red-text">
            <p className="font-semibold">{t.config.basic.catalogUnavailable}</p>
            <p>{t.config.basic.catalogReason(describeError(catalogError))}</p>
            <p role="note" className="text-ink-700">
              {`${t.runtime.picker.inUse} `}
              <span className="font-mono">{`${model.provider} / ${model.modelId}`}</span>
            </p>
          </div>
        )}
        <FieldError message={modelError} />
        <FieldError message={thinkingError} />
      </div>

      {/* The Codex speed, and how the chosen runtime differs from Pi (going by the model in the form, or the Agent's
          current runtime when the catalog is unavailable). */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] items-start gap-3 empty:hidden">
        {hasSpeed && (
          <CodexServiceTierPicker model={chosenModel} value={serviceTier} onChange={setServiceTier} error={fieldMessages(update.error, (field) => field === 'serviceTier')} />
        )}
        <RuntimeDifferences runtime={activeRuntime} className="col-span-full" />
      </div>

      {!isAgentNameConflict(update.error) && <ErrorAlert error={unmatchedFieldError(update.error, shownInline)} />}
      {serverUpdated && dirty && (
        <Alert variant="warning" role="status">
          <AlertDescription className="text-[13px] font-medium text-ink">{t.config.basic.serverUpdated}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
        {dirty && (
          <p role="status" className="mr-auto rounded-full border border-hairline bg-tint-yellow px-3 py-0.5 text-[12.5px] font-medium">
            {t.common.unsaved}
          </p>
        )}
        {notice && !dirty && (
          <p
            className="mr-auto rounded-full border border-hairline bg-tint-green px-3 py-0.5 text-[12.5px] font-medium text-green-text"
            role="status"
          >
            {notice}
          </p>
        )}
        <Button size="sm" disabled={!dirty || !model || name.trim() === '' || update.isPending} onClick={save}>
          {update.isPending ? t.common.saving : t.common.save}
        </Button>
      </div>
    </Section>
  )
}
