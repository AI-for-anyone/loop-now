import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link, Navigate, useNavigate } from 'react-router'
import { DropdownMenu, Popover as PopoverPrimitive } from 'radix-ui'
import { ArrowRightIcon, ArrowUpIcon, CheckIcon, ChevronDownIcon, DownloadIcon, FolderPlusIcon, LightbulbIcon, ListChecksIcon, RefreshCwIcon, ShieldCheckIcon, UserRoundPlusIcon } from 'lucide-react'
import { api, call, type Schemas } from '@/api/client'
import { useRelayAccount } from '@/api/devices'
import { useAgents, useContextInfo, useCreateAgent, useModelProviders, useModels, useRefreshRuntimes, useRuntimes } from '@/api/queries'
import { ErrorAlert } from '@/components/ErrorAlert'
import { RunnerPicker, type RunnerChoice } from '@/components/runner-picker/RunnerPicker'
import { RuntimeMark } from '@/components/runner-picker/RuntimeMark'
import { SetupCommands } from '@/components/runner-picker/RunnerSetup'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { setChatDraftText } from '@/features/chat/draft-store'
import { accountIdentity } from '@/features/devices/account-identity'
import { PermissionModeIcon } from '@/features/permissions/PermissionModePicker'
import { t } from '@/i18n'
import { isAgentNameConflict } from '@/lib/errors'
import { shortModelName } from '@/lib/model-name'
import { PERMISSION_MODES } from '@/lib/permissions'
import { firstRunFeatured, firstRunModel, firstRunOrder, runtimeModelCount, runtimeProblemText, runtimeReadiness, statusOf, useRuntimeLookup, type RuntimeDefinition, type RuntimeProblem, type RuntimeReadiness } from '@/lib/runtime'
import { agentPath, PLATFORM } from '@/lib/scope'
import { cn } from '@/lib/utils'
import { markFirstRunShown, updateFirstRun, useFirstRun } from './first-run'
import { personForPrompt } from './guide-values'

const copy = t.onboarding
type Mode = Schemas['PermissionMode']
type Stage = 'cli' | 'compose'

interface Tool {
  definition: RuntimeDefinition
  status: Schemas['RuntimeStatus'] | undefined
  readiness: RuntimeReadiness
}

// The AI coding tools on this computer, in the first run's order, each as ready or what keeps it from running (GET /runtimes, with
// the model catalog for one that cannot tell its login).
function useTools() {
  const lookup = useRuntimeLookup()
  const statuses = useRuntimes()
  const catalog = useModelProviders()
  const read = { checking: statuses.isLoading, failed: statuses.isError }
  const tools: Tool[] = firstRunOrder(lookup.all).map((definition) => {
    const status = statusOf(statuses.data?.runtimes, definition)
    return { definition, status, readiness: runtimeReadiness({ ...read, status, modelCount: runtimeModelCount(catalog.data?.providers, definition) }) }
  })
  const settled = lookup.all.length > 0 && !statuses.isLoading
  return { tools, settled, unreadable: statuses.isError }
}

const isReady = (tool: Tool) => tool.readiness.state === 'ready'

// The first run (DESIGN “First run”): an AI coding tool first (skipped when one is ready), then one sentence to the Guide, a new global
// Agent that sets up the first project, its Manager and a hello world task. Opens by itself on a console with no Agents (the overview
// sends it here once per session until “Not now”), and from the account menu's “Get started” while the first run is not done. Once
// the Guide exists, its conversation is where the first run goes on.
export function StartPage() {
  const navigate = useNavigate()
  const firstRun = useFirstRun()
  const platformAgents = useAgents(PLATFORM)
  const { tools, settled, unreadable } = useTools()
  const [stage, setStage] = useState<Stage | null>(null)
  useEffect(() => markFirstRunShown(), [])
  // Decided once, when the tools are first known: the AI coding tool step is skipped when one is ready.
  if (stage === null && settled) setStage(tools.some(isReady) ? 'compose' : 'cli')

  const guide = firstRun.guideId ? platformAgents.data?.agents.find((agent) => agent.id === firstRun.guideId) : undefined
  if (guide) return <Navigate to={agentPath({ kind: 'platform' }, guide.id, 'chat')} replace />
  // Whether the Guide is still there is not known yet: nothing to show until it is.
  if (firstRun.guideId && platformAgents.isPending) return null

  const ready = tools.find(isReady)
  return (
    <div data-start-page className="flex h-full min-h-0 flex-col overflow-y-auto bg-surface-canvas">
      <div className="flex shrink-0 items-center justify-end gap-1 px-3 pt-3 sm:px-5">
        <Button variant="ghost" size="sm" className="text-ink-500" asChild>
          <Link to="/import">
            <DownloadIcon aria-hidden="true" />
            {copy.start.import}
          </Link>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-ink-500"
          onClick={() => {
            updateFirstRun({ skipped: true })
            void navigate('/')
          }}
        >
          {copy.start.skip}
        </Button>
      </div>
      <div className="flex flex-1 justify-center px-4 pt-6 pb-14 sm:px-8 sm:pt-10">
        {stage && (
          <div className={cn('w-full', stage === 'cli' ? 'max-w-[680px]' : 'max-w-[760px] sm:pt-6')}>
            <Stepper stage={stage} readyName={ready?.definition.name ?? null} onBack={() => setStage('cli')} />
            {stage === 'cli' ? (
              <CliStage tools={tools} canGoOn={Boolean(ready) || unreadable} onNext={() => setStage('compose')} />
            ) : (
              <ComposeStage tools={tools} />
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function Stepper({ stage, readyName, onBack }: { stage: Stage; readyName: string | null; onBack: () => void }) {
  const pill = 'inline-flex h-8 items-center gap-2 rounded-full pr-3.5 pl-1 whitespace-nowrap'
  const dot = 'inline-flex size-6 items-center justify-center rounded-full text-[12px]'
  const first =
    stage === 'cli' ? (
      <span aria-current="step" className={cn(pill, 'bg-ink text-surface-canvas')}>
        <span className={cn(dot, 'bg-surface-canvas text-ink')}>1</span>
        {copy.start.stepCli}
      </span>
    ) : (
      <button type="button" onClick={onBack} title={copy.start.backToCli} className={cn(pill, 'cursor-pointer border border-hairline-strong bg-surface-control text-ink outline-none hover:bg-surface-hover focus-visible:shadow-focus')}>
        <span className={cn(dot, 'bg-green text-white')}>
          <CheckIcon aria-hidden="true" className="size-3.5" strokeWidth={3} />
        </span>
        {readyName ? copy.start.stepDone(readyName) : copy.start.stepCli}
      </button>
    )
  return (
    <ol aria-label={copy.start.steps} className="mb-7 flex items-center justify-center gap-2.5 text-[13px] font-semibold sm:mb-9">
      <li className="flex items-center">{first}</li>
      <li className="flex items-center gap-2.5">
        <span aria-hidden="true" className={cn('h-px w-8 sm:w-14', stage === 'compose' ? 'bg-ink' : 'bg-hairline-strong')} />
        <span
          aria-current={stage === 'compose' ? 'step' : undefined}
          className={cn(pill, stage === 'compose' ? 'bg-ink text-surface-canvas' : 'border border-dashed border-hairline-strong text-ink-500')}
        >
          <span className={cn(dot, stage === 'compose' ? 'bg-surface-canvas text-ink' : 'bg-surface-subtle text-ink-500')}>2</span>
          {copy.start.stepCompose}
        </span>
      </li>
    </ol>
  )
}

// ---- Step 1: an AI coding tool ----

const problemTone = (problem: RuntimeProblem) => (problem === 'logged_out' || problem === 'models_unread' ? 'warning' : problem === 'not_found' ? 'neutral' : 'danger')

function StateBadge({ readiness }: { readiness: RuntimeReadiness }) {
  if (readiness.state === 'ready') return <Badge tone="success">{t.runtime.picker.ready}</Badge>
  if (readiness.state === 'problem') return <Badge tone={problemTone(readiness.problem)}>{t.runtime.picker.problem[readiness.problem]}</Badge>
  return <Badge tone="neutral">{readiness.state === 'checking' ? t.runtime.picker.checking : t.runtime.picker.unknown}</Badge>
}

function detailOf({ definition, status, readiness }: Tool): string {
  const version = status?.version ?? null
  if (readiness.state === 'ready') {
    const login = status?.login
    if (login?.state !== 'logged_in') return copy.cli.readyUnknownLogin(version)
    return copy.cli.ready(version, login.subscriptionType ? t.runtime.status.subscription(login.subscriptionType) : null)
  }
  if (readiness.state !== 'problem') return readiness.state === 'checking' ? copy.cli.checking : ''
  if (readiness.problem === 'not_found') return copy.cli.missing
  if (readiness.problem === 'logged_out' || readiness.problem === 'models_unread') return copy.cli.loggedOut(version)
  return runtimeProblemText(definition, readiness.problem, version)
}

function ToolRow({ tool, open, onToggle }: { tool: Tool; open: boolean; onToggle: () => void }) {
  const panelId = useId()
  const problem = tool.readiness.state === 'problem' ? tool.readiness.problem : null
  const head = (
    <>
      <RuntimeMark runtime={tool.definition} className="size-9" />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[15px] font-semibold text-ink">{tool.definition.name}</span>
        <span className="mt-1 block truncate text-[12.5px] text-ink-500">{detailOf(tool)}</span>
      </span>
      <StateBadge readiness={tool.readiness} />
    </>
  )
  return (
    <li className={cn('min-w-0', open && 'bg-surface-subtle/60')}>
      {problem ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={copy.cli.toggle(tool.definition.name)}
          onClick={onToggle}
          className="flex w-full min-w-0 cursor-pointer items-center gap-3 px-3.5 py-3 text-left outline-none hover:bg-surface-hover/60 focus-visible:shadow-focus sm:px-4"
        >
          {head}
          <ChevronDownIcon aria-hidden="true" className={cn('size-4 shrink-0 text-ink-500 transition-transform', open && 'rotate-180')} />
        </button>
      ) : (
        <div className="flex min-w-0 items-center gap-3 px-3.5 py-3 sm:px-4">
          {head}
          {tool.readiness.state === 'ready' && (
            <span aria-hidden="true" className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-green text-white">
              <CheckIcon className="size-3.5" strokeWidth={3} />
            </span>
          )}
        </div>
      )}
      {problem && open && (
        <div id={panelId} className="grid gap-2.5 border-t border-dashed border-hairline-strong px-3.5 pt-3 pb-3.5 sm:pr-4 sm:pl-[64px]">
          <SetupCommands runtime={tool.definition} problem={problem} />
        </div>
      )}
    </li>
  )
}

function CliStage({ tools, canGoOn, onNext }: { tools: Tool[]; canGoOn: boolean; onNext: () => void }) {
  const refresh = useRefreshRuntimes()
  const notInstalled = (tool: Tool) => tool.readiness.state === 'problem' && tool.readiness.problem === 'not_found'
  // Claude Code and Codex always have a row of their own, and so does any other tool that is installed; the others share one row.
  const shown = tools.filter((tool) => firstRunFeatured(tool.definition) || !notInstalled(tool))
  const folded = tools.filter((tool) => !shown.includes(tool))
  const [unfolded, setUnfolded] = useState(false)
  const ready = tools.find(isReady)
  // Nothing ready: the first tool's install and login commands are open.
  const [openId, setOpenId] = useState<string | null>(() => (ready ? null : (shown.find((tool) => tool.readiness.state === 'problem')?.definition.id ?? null)))
  const rows = unfolded ? tools : shown
  const toggle = (id: string) => setOpenId((current) => (current === id ? null : id))
  return (
    <>
      <h1 className="text-center font-display-cn text-[28px] leading-tight font-bold tracking-[-0.01em] text-ink sm:text-[38px]">{copy.cli.title}</h1>
      <p className="mx-auto mt-3 max-w-[600px] text-center text-[15px] leading-relaxed text-ink-700">{copy.cli.lead}</p>
      <div className="mt-7 grid gap-3">
        <p className="flex items-start gap-2 rounded-ticket bg-tint-blue px-3 py-2 text-[13px] leading-relaxed text-ink">
          <LightbulbIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-riso-blue" />
          {copy.cli.hint}
        </p>
        <ul className="divide-y divide-hairline overflow-hidden rounded-card border border-hairline-strong bg-surface-control shadow-surface">
          {rows.map((tool) => (
            <ToolRow key={tool.definition.id} tool={tool} open={openId === tool.definition.id} onToggle={() => toggle(tool.definition.id)} />
          ))}
          {!unfolded && folded.length > 0 && (
            <li className="min-w-0">
              <button type="button" aria-expanded={false} onClick={() => setUnfolded(true)} className="flex w-full min-w-0 cursor-pointer items-center gap-3 px-3.5 py-2.5 text-left outline-none hover:bg-surface-hover/60 focus-visible:shadow-focus sm:px-4">
                <span aria-hidden="true" className="flex shrink-0 gap-1">
                  {folded.map((tool) => (
                    <RuntimeMark key={tool.definition.id} runtime={tool.definition} className="size-6" />
                  ))}
                </span>
                <span className="min-w-0 flex-1 truncate text-[13.5px] text-ink-700">
                  {copy.cli.more(folded.map((tool) => tool.definition.name))}
                  <span className="text-ink-500"> · {copy.cli.moreHint}</span>
                </span>
                <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 text-ink-500" />
              </button>
            </li>
          )}
        </ul>
        <ErrorAlert error={refresh.error} />
        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 flex-[1_1_260px] flex-wrap items-center gap-x-3 gap-y-1.5">
            <Button variant="secondary" size="sm" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
              <RefreshCwIcon aria-hidden="true" className={cn(refresh.isPending && 'animate-spin')} />
              {refresh.isPending ? copy.cli.rechecking : copy.cli.recheck}
            </Button>
            {ready ? (
              <p role="status" className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-green-text">
                <CheckIcon aria-hidden="true" className="size-4" strokeWidth={3} />
                {copy.cli.readyLine(ready.definition.name)}
              </p>
            ) : (
              <p className="text-[12.5px] text-ink-500">{copy.cli.recheckNote}</p>
            )}
          </div>
          <div className="flex items-center gap-3">
            {!canGoOn && <p className="hidden text-[12.5px] text-ink-500 md:block">{copy.cli.waiting}</p>}
            <Button disabled={!canGoOn} onClick={onNext}>
              {copy.cli.next}
              <ArrowRightIcon aria-hidden="true" />
            </Button>
          </div>
        </div>
      </div>
    </>
  )
}

// ---- Step 2: one sentence to the Guide ----

const chipClass =
  'inline-flex h-8 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full border border-hairline-strong bg-surface-subtle pr-2.5 pl-1.5 text-[13px] font-medium text-ink outline-none transition-colors hover:bg-surface-hover focus-visible:shadow-focus aria-expanded:bg-surface-hover'
const kbdClass = 'rounded-stamp border border-hairline-strong bg-surface-control px-1.5 font-sans text-[11.5px] leading-[19px] font-semibold text-ink-700 shadow-[0_1px_0_var(--hairline-strong)]'

// The model the Guide starts on: the person's choice, else the first run's model for the first ready tool (lib/runtime firstRunModel).
function useDefaultModel(runtime: RuntimeDefinition | undefined): Schemas['ModelRef'] | null {
  const catalog = useModelProviders()
  const own = catalog.data?.providers.filter((provider) => provider.runtime === runtime?.id) ?? []
  const provider = own.find((candidate) => candidate.modelCount > 0) ?? own[0]
  const models = useModels(provider?.id ?? null)
  const modelId = runtime && models.data ? firstRunModel(runtime, models.data.models) : null
  return provider && modelId ? { provider: provider.id, modelId } : null
}

function RunnerChip({ model, runtime, thinkingLevel, onChoose, onThinkingChange }: { model: Schemas['ModelRef'] | null; runtime: RuntimeDefinition | undefined; thinkingLevel: Schemas['ThinkingLevel'] | null; onChoose: (choice: RunnerChoice) => void; onThinkingChange: (level: Schemas['ThinkingLevel'] | null) => void }) {
  const [open, setOpen] = useState(false)
  const labelId = useId()
  const models = useModels(model?.provider ?? null)
  const found = model ? models.data?.models.find((candidate) => candidate.id === model.modelId) : undefined
  const text = runtime && model ? copy.compose.runner(runtime.name, shortModelName(found ?? model.modelId)) : copy.compose.noRunner
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger className={chipClass} aria-label={copy.compose.runnerLabel(text)}>
        {runtime && <RuntimeMark runtime={runtime} className="size-5" />}
        <span className="min-w-0 truncate">{text}</span>
        <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 text-ink-500" />
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          role="dialog"
          aria-labelledby={labelId}
          side="bottom"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="runner-popover z-50 flex max-h-[calc(100dvh-80px)] sm:max-h-[min(480px,var(--radix-popover-content-available-height,calc(100dvh-140px)))] w-[min(calc(100vw-32px),680px)] flex-col overflow-hidden rounded-panel border border-hairline-strong bg-surface-elevated text-ink shadow-floating outline-none"
        >
          <span id={labelId} className="sr-only">{t.runtime.picker.label}</span>
          <div className="flex min-h-0 flex-1 flex-col">
            <RunnerPicker variant="popover" labelledBy={labelId} value={model} thinkingLevel={thinkingLevel} onChoose={onChoose} onThinkingChange={onThinkingChange} />
          </div>
          <div className="flex shrink-0 items-center justify-end border-t border-hairline bg-surface-subtle/60 px-3 py-1.5">
            <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>
              {copy.compose.done}
            </Button>
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

function ModeChip({ mode, runtime, onChange }: { mode: Mode; runtime: RuntimeDefinition | undefined; onChange: (mode: Mode) => void }) {
  const names = t.runtime.picker.menus.shortPermission
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className={cn(chipClass, 'pl-2.5')} aria-label={copy.compose.modeLabel(names[mode])}>
        <ShieldCheckIcon aria-hidden="true" className="size-4 shrink-0 text-green-text" strokeWidth={2.2} />
        <span className="min-w-0 truncate">{names[mode]}</span>
        <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 text-ink-500" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content side="bottom" align="start" sideOffset={8} collisionPadding={12} className="z-50 w-[min(320px,calc(100vw-24px))] rounded-panel border border-hairline-strong bg-surface-elevated p-1.5 text-ink shadow-floating outline-none">
          <DropdownMenu.RadioGroup value={mode} onValueChange={(value) => onChange(value as Mode)}>
            {PERMISSION_MODES.map((candidate) => (
              <DropdownMenu.RadioItem
                key={candidate}
                value={candidate}
                disabled={runtime !== undefined && !runtime.capabilities.permissionModes.includes(candidate)}
                className="flex cursor-pointer items-start gap-2.5 rounded-ticket px-2.5 py-2 outline-none select-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[highlighted]:bg-surface-hover"
              >
                <PermissionModeIcon mode={candidate} className="mt-0.5 size-4 shrink-0 text-ink-700" />
                <span className="min-w-0 flex-1 leading-snug">
                  <span className="block text-[14px] font-semibold">{t.permissions.modes[candidate].name}</span>
                  <span className="block text-[12.5px] text-ink-500">{t.permissions.modes[candidate].hint}</span>
                </span>
                <DropdownMenu.ItemIndicator>
                  <CheckIcon aria-hidden="true" className="mt-0.5 size-4 text-riso-blue" />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

// The person's name for the hello world page: their Loop Now account's, when signed in on this computer.
function usePersonName(): string | null {
  const local = useContextInfo().data?.door === 'local'
  const account = useRelayAccount(local)
  return local ? personForPrompt(accountIdentity(account.data).name) : null
}

const planIcons = [FolderPlusIcon, UserRoundPlusIcon, ListChecksIcon]
// Fine pointers get the message box focused at once; on a phone the keyboard would cover the page before it is read.
const focusAtOnce = () => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches

function ComposeStage({ tools }: { tools: Tool[] }) {
  const navigate = useNavigate()
  const lookup = useRuntimeLookup()
  const create = useCreateAgent(PLATFORM)
  const person = usePersonName()
  const ready = tools.find(isReady) ?? tools[0]
  const fallback = useDefaultModel(ready?.definition)
  const [choice, setChoice] = useState<RunnerChoice | null>(null)
  const [thinkingLevel, setThinkingLevel] = useState<Schemas['ThinkingLevel'] | null>(null)
  const [mode, setMode] = useState<Mode>('supervised')
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const model = choice?.model ?? fallback
  const runtime = model ? lookup.forProvider(model.provider) : ready?.definition
  const canSend = text.trim() !== '' && model !== null && !sending

  const fill = () => {
    setText(copy.compose.ghost)
    inputRef.current?.focus()
  }

  const send = async () => {
    const message = text.trim()
    if (!message || !model || sending) return
    setSending(true)
    setError(null)
    const body: Schemas['AgentCreate'] = {
      name: copy.guide.name,
      model,
      permissionMode: mode,
      prompt: copy.guide.prompt({ person, provider: model.provider, model: model.modelId, mode }),
      ...(thinkingLevel ? { thinkingLevel } : {}),
    }
    try {
      // A name already taken (an Agent of that name from before) gets a number: Guide 2, Guide 3, ...
      let agent: Schemas['Agent'] | null = null
      for (let attempt = 1; agent === null; attempt += 1) {
        try {
          agent = await create.mutateAsync({ ...body, name: attempt === 1 ? body.name : `${body.name} ${attempt}` })
        } catch (failure) {
          if (!isAgentNameConflict(failure) || attempt >= 5) throw failure
        }
      }
      updateFirstRun({ guideId: agent.id, skipped: false })
      // If the message does not go out, it waits in the Guide's message box instead of being lost.
      await call(api.POST('/agents/{agentId}/messages', { params: { path: { agentId: agent.id } }, body: { text: message } })).catch(() => setChatDraftText(agent.id, message))
      void navigate(agentPath({ kind: 'platform' }, agent.id, 'chat'))
    } catch (failure) {
      setError(failure)
      setSending(false)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Tab' && !event.shiftKey && text === '') {
      event.preventDefault()
      fill()
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void send()
    }
  }

  return (
    <>
      <h1 className="text-center font-display-cn text-[32px] leading-tight font-bold tracking-[-0.015em] text-ink sm:text-[46px]">{copy.compose.title}</h1>
      <p className="mx-auto mt-3 max-w-[560px] text-center text-[15px] leading-relaxed text-ink-700">{copy.compose.lead}</p>
      <form
        className="mt-8"
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        <div className="rounded-[22px] border border-riso-blue/45 bg-surface-elevated shadow-[0_0_0_4px_rgb(0_102_219/0.08),0_18px_48px_-18px_rgb(15_23_42/0.28)] focus-within:border-riso-blue [[data-skin=plate]_&]:border-ink [[data-skin=plate]_&]:shadow-[6px_6px_0_var(--riso-blue)]">
          <div className="relative px-5 pt-5 pb-3 sm:px-6">
            <textarea
              ref={inputRef}
              aria-label={copy.compose.label}
              placeholder={copy.compose.ghost}
              value={text}
              rows={3}
              autoFocus={focusAtOnce()}
              disabled={sending}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={onKeyDown}
              className="relative z-[1] block min-h-[100px] w-full resize-none bg-transparent text-[18px] leading-[1.55] text-ink outline-none placeholder:text-transparent sm:min-h-[116px] sm:text-[19px]"
            />
            {text === '' && (
              <p aria-hidden="true" className="pointer-events-none absolute inset-x-5 top-5 z-[2] text-[18px] leading-[1.55] text-ink-500 sm:inset-x-6 sm:text-[19px]">
                {copy.compose.ghost}
                <span className="ml-2.5 hidden translate-y-[-2px] items-center gap-1.5 align-middle text-[12.5px] font-medium text-ink-500 sm:inline-flex">
                  <kbd className={kbdClass}>Tab</kbd>
                  {copy.compose.tab}
                </span>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={fill}
                  className="pointer-events-auto ml-2 inline-flex translate-y-[-2px] cursor-pointer items-center rounded-full border border-hairline-strong bg-surface-control px-2.5 align-middle text-[12.5px] leading-6 font-semibold text-ink-700 sm:hidden"
                >
                  {copy.compose.tapToFill}
                </button>
              </p>
            )}
          </div>
          <div className="flex items-end gap-2 px-3 pb-3 sm:items-center sm:px-4">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <RunnerChip
                model={model}
                runtime={runtime}
                thinkingLevel={thinkingLevel}
                onChoose={(next) => {
                  setChoice(next)
                  setThinkingLevel(next.thinkingLevel)
                }}
                onThinkingChange={setThinkingLevel}
              />
              <ModeChip mode={mode} runtime={runtime} onChange={setMode} />
            </div>
            <span className="flex shrink-0 items-center gap-2.5">
              <span className="hidden min-w-0 truncate text-[12.5px] text-ink-500 md:inline">
                {copy.compose.to} <b className="font-semibold text-ink">{copy.guide.name}</b> · {copy.compose.guideHint}
              </span>
              <button
                type="submit"
                aria-label={sending ? copy.compose.sending : copy.compose.send}
                disabled={!canSend}
                className={cn(
                  'inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:shadow-focus disabled:cursor-not-allowed',
                  canSend ? 'bg-cta-bg text-cta-fg shadow-[0_2px_8px_rgb(0_102_219/0.35)] hover:bg-cta-hover' : 'bg-surface-subtle text-[var(--ink-faint)] ring-1 ring-hairline-strong',
                )}
              >
                <ArrowUpIcon aria-hidden="true" className={cn('size-[18px]', sending && 'animate-pulse')} strokeWidth={2.6} />
              </button>
            </span>
          </div>
        </div>
      </form>
      <ErrorAlert error={error} className="mt-3" />
      <KeyHints />
      <div className="mt-9 grid gap-3">
        <ol className="grid gap-2 sm:grid-cols-3 sm:gap-3">
          {copy.compose.plan.map((label, index) => {
            const Icon = planIcons[index]
            return (
              <li key={label} className="relative flex items-center gap-2.5 rounded-card border border-dashed border-hairline-strong px-3 py-2.5">
                <span aria-hidden="true" className="inline-flex size-7 shrink-0 items-center justify-center rounded-ticket bg-surface-subtle text-ink-700">
                  <Icon className="size-4" strokeWidth={2} />
                </span>
                <span className="min-w-0 text-[13.5px] leading-snug font-medium text-ink-700">
                  <span className="mr-1.5 font-mono text-[12px] text-ink-500">{index + 1}</span>
                  {label}
                </span>
                {index < copy.compose.plan.length - 1 && <ArrowRightIcon aria-hidden="true" className="absolute top-1/2 -right-[13px] z-10 hidden size-3.5 -translate-y-1/2 rounded-full bg-surface-canvas text-ink-500 sm:block" />}
              </li>
            )
          })}
        </ol>
        <p className="flex items-center justify-center gap-1.5 text-center text-[12.5px] text-ink-500">
          <ShieldCheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-green-text" strokeWidth={2.2} />
          {copy.compose.planNote}
        </p>
      </div>
    </>
  )
}

function KeyHints() {
  const kbd = 'rounded-stamp border border-hairline-strong bg-surface-control px-1.5 font-sans text-[11px] leading-[17px] font-medium text-ink-700'
  const keys: [string, string][] = [
    ['Tab', copy.compose.keys.tab],
    ['Enter', copy.compose.keys.enter],
    ['Shift + Enter', copy.compose.keys.newline],
  ]
  const parts: ReactNode[] = keys.map(([key, label], index) => (
    <span key={key} className="inline-flex items-center gap-1.5">
      {index > 0 && <span aria-hidden="true" className="mx-1 text-hairline-strong">·</span>}
      <kbd className={kbd}>{key}</kbd>
      {label}
    </span>
  ))
  return <p className="mt-3 hidden flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-[12px] text-ink-500 sm:flex">{parts}</p>
}
