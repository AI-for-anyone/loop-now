import { useId, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ErrorAlert, FieldError } from '@/components/ErrorAlert'
import { RunnerPicker } from '@/components/runner-picker/RunnerPicker'
import { RuntimeDifferences } from '@/features/agent-config/RuntimeNotes'
import { PromptWriter } from '@/features/writing/PromptWriter'
import { CodexServiceTierPicker } from '@/components/CodexServiceTierPicker'
import type { Schemas } from '@/api/client'
import { useCreateAgent, useModels } from '@/api/queries'
import { t } from '@/i18n'
import { agentNameError, fieldMessages, isAgentNameConflict, isModelField, unmatchedFieldError } from '@/lib/errors'
import { nameRuleError } from '@/lib/names'
import { useRuntimeLookup } from '@/lib/runtime'
import { usePermissionSettings } from '@/api/permissions'
import { asksByOwnRules, effectiveMode } from '@/lib/permissions'
import { keptTier, PI_CODEX_PROVIDER, speedChoices } from '@/lib/service-tier'
import { agentPath, scopeKey, type Scope } from '@/lib/scope'
import { cn } from '@/lib/utils'

// The New Agent dialog; the Agent is created in the current project or the platform. The list header and the first-use empty
// state open the same dialog, and AgentsPage holds its open/closed state. Who runs it comes first: the runner picker (runtime, model,
// thinking level), then the name and the prompt. initialModel starts the picker on a model (the first run's next steps: the one the
// Guide ran on); without it the picker starts on nothing chosen.
export function CreateAgentDialog({ scope, onClose, initialModel = null }: { scope: Scope; onClose: () => void; initialModel?: Schemas['ModelRef'] | null }) {
  const navigate = useNavigate()
  const runnerLabel = useId()
  const create = useCreateAgent(scopeKey(scope))
  const runtimes = useRuntimeLookup()
  const [name, setName] = useState('')
  const [model, setModel] = useState<Schemas['ModelRef'] | null>(initialModel)
  const [thinkingLevel, setThinkingLevel] = useState<Schemas['ThinkingLevel'] | null>(null)
  const [serviceTier, setServiceTier] = useState<Schemas['CodexServiceTier'] | null>(null)
  const [prompt, setPrompt] = useState('')
  const chosenModel = useModels(model?.provider ?? null).data?.models.find((item) => item.id === model?.modelId)
  const hasSpeed = model?.provider === PI_CODEX_PROVIDER || speedChoices(chosenModel).length > 0
  const [missing, setMissing] = useState<{ name?: string; model?: string }>({})

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const next = { name: name.trim() ? nameRuleError(name) : t.createAgent.nameRequired, model: model ? undefined : t.createAgent.modelRequired }
    setMissing(next)
    if (next.name || next.model || !model) return
    const agent = await create.mutateAsync({ name, model, ...(thinkingLevel ? { thinkingLevel } : {}), ...(hasSpeed && serviceTier ? { serviceTier } : {}), ...(prompt ? { prompt } : {}) }).catch(() => null)
    if (agent) {
      onClose()
      void navigate(agentPath(scope, agent.id, 'config'))
    }
  }

  const nameError = missing.name ?? agentNameError(create.error, scope.kind)
  const modelError = missing.model ?? fieldMessages(create.error, isModelField)
  // How the chosen runtime differs from Pi, worth knowing the moment it is chosen.
  const chosenRuntime = model ? runtimes.forProvider(model.provider) : undefined
  // The new Agent gets the default permission mode (Settings). A runtime that never asks (Pi) is created on Full access instead (no mode
  // is sent; the server decides), one without the default mode runs it as Supervised, and one that asks by its own rules lets some
  // actions through: said before it is created.
  const defaultMode = usePermissionSettings().data?.defaultMode
  const modeNote =
    chosenRuntime && defaultMode && defaultMode !== 'full'
      ? !chosenRuntime.capabilities.permissionModes.includes('supervised')
        ? t.permissions.newAgentOnlyFull(chosenRuntime.name)
        : effectiveMode(defaultMode, chosenRuntime) !== defaultMode
          ? t.permissions.fallback(chosenRuntime.name, t.permissions.modes[defaultMode].name)
          : null
      : null
  const ownRules = chosenRuntime && defaultMode && asksByOwnRules(defaultMode, chosenRuntime) ? t.permissions.ownRules(chosenRuntime.name) : null

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* Escape inside the Write with AI panel closes that panel, not the dialog with everything typed in it. */}
      <DialogContent kind="create" className="sm:max-w-[660px]" onEscapeKeyDown={(event) => event.target instanceof Element && event.target.closest('[data-prompt-writer]') && event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{t.createAgent.title}</DialogTitle>
        </DialogHeader>
        <form className="grid gap-[18px]" onSubmit={(e) => void submit(e)} noValidate>
          <div className="grid gap-2">
            <span id={runnerLabel} className="text-[14px] leading-snug font-semibold">{t.runtime.picker.label}</span>
            <RunnerPicker
              labelledBy={runnerLabel}
              value={model}
              thinkingLevel={thinkingLevel}
              invalid={Boolean(modelError)}
              onChoose={(choice) => {
                setServiceTier(keptTier(serviceTier, model?.provider, choice.model.provider, choice.listed))
                setModel(choice.model)
                setThinkingLevel(choice.thinkingLevel)
              }}
              onThinkingChange={setThinkingLevel}
            />
            <FieldError message={modelError} />
            <FieldError message={fieldMessages(create.error, (field) => field === 'thinkingLevel')} />
            {modeNote && <p role="note" className="text-[13px] font-medium text-ink-700">{modeNote}</p>}
            {ownRules && <p role="note" className="text-[13px] font-medium text-ink-700">{ownRules}</p>}
          </div>
          {(hasSpeed || chosenRuntime) && (
            <div className={cn('grid items-start gap-4', hasSpeed && chosenRuntime && 'sm:grid-cols-2')}>
              {hasSpeed && <CodexServiceTierPicker model={chosenModel} value={serviceTier} onChange={setServiceTier} error={fieldMessages(create.error, (field) => field === 'serviceTier')} />}
              <RuntimeDifferences runtime={chosenRuntime} brief />
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="create-agent-name">{t.config.basic.name}</Label>
            <Input id="create-agent-name" value={name} aria-invalid={nameError ? true : undefined} onChange={(e) => setName(e.target.value)} />
            <FieldError message={nameError} />
          </div>
          {/* Write with AI knows the project (none for a platform Agent) and the name typed so far, when it is a valid name. */}
          <PromptWriter
            label={<Label htmlFor="create-agent-prompt">{t.config.basic.prompt}</Label>}
            text={prompt}
            onReplace={setPrompt}
            ask={{ target: 'agent', ...(scope.kind === 'project' ? { projectId: scope.project.id } : {}), ...(name.trim() && !nameRuleError(name) ? { agentName: name } : {}) }}
          >
            {(writing) => <Textarea id="create-agent-prompt" rows={4} placeholder={t.config.basic.promptPlaceholder} value={prompt} disabled={writing} onChange={(e) => setPrompt(e.target.value)} />}
          </PromptWriter>
          {!isAgentNameConflict(create.error) && <ErrorAlert error={unmatchedFieldError(create.error, (field) => field === 'name' || field === 'thinkingLevel' || field === 'serviceTier' || isModelField(field))} />}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              {t.common.cancel}
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {t.createAgent.submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
