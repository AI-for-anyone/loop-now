import { useId, useState, type FormEvent } from 'react'
import { CheckIcon, ExternalLinkIcon, FolderOpenIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { useUpdateAgent } from '@/api/queries'
import { ErrorAlert, FieldError } from '@/components/ErrorAlert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { PathPicker } from '@/features/desktop/PathPicker'
import { PermissionModePicker } from '@/features/permissions/PermissionModePicker'
import { effectiveMode } from '@/lib/permissions'
import { useDirtyForm } from '@/features/prompts/draft-navigation'
import { t } from '@/i18n'
import { fieldMessages } from '@/lib/errors'
import { useRuntimeLookup, type RuntimeDefinition } from '@/lib/runtime'
import { cn } from '@/lib/utils'
import { Section } from './Section'
import { sectionTitleId } from './sections'

const copy = t.config.work

function Saved({ show }: { show: boolean }) {
  if (!show) return null
  return (
    <span role="status" className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-green-text">
      <CheckIcon aria-hidden="true" className="size-3.5" strokeWidth={3} />
      {t.permissions.saved}
    </span>
  )
}

// The folder the Agent works in: empty is the workspace Loop Now gives it. Saved with its own button (a path is typed or chosen in the
// system dialog); registers dirty state so switching tabs or leaving the page does not silently lose an unsaved path.
function FolderField({ agent, runtime }: { agent: Schemas['Agent']; runtime: RuntimeDefinition | undefined }) {
  const update = useUpdateAgent(agent.id)
  const ids = { input: useId(), hint: useId() }
  const [path, setPath] = useState(agent.workingDirectory ?? '')
  const [saved, setSaved] = useState(false)
  // A change from elsewhere replaces the field only when nothing is typed in it.
  const [base, setBase] = useState(agent.workingDirectory ?? '')
  if ((agent.workingDirectory ?? '') !== base) {
    if (path.trim() === base) setPath(agent.workingDirectory ?? '')
    setBase(agent.workingDirectory ?? '')
  }
  const unsupported = runtime !== undefined && !runtime.capabilities.workingDirectory
  const changed = path.trim() !== (agent.workingDirectory ?? '')
  useDirtyForm('work-folder', changed)

  const save = (next: string | null) => {
    setSaved(false)
    update.mutate({ workingDirectory: next }, { onSuccess: () => { setSaved(true); setPath(next ?? '') } })
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (changed) save(path.trim() || null)
  }
  const error = fieldMessages(update.error, (field) => field === 'workingDirectory')
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <Label htmlFor={ids.input} className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold">
        <FolderOpenIcon aria-hidden="true" className="size-4 text-ink-700" strokeWidth={2.2} />
        {copy.folder.label}
      </Label>
      <p id={ids.hint} className="text-[12.5px] text-ink-700">{copy.folder.hint}</p>
      <PathPicker kind="directory" value={path} onPick={setPath} disabled={unsupported || update.isPending}>
        <Input
          id={ids.input}
          value={path}
          onChange={(event) => setPath(event.target.value)}
          placeholder={copy.folder.placeholder}
          aria-describedby={ids.hint}
          aria-invalid={error ? true : undefined}
          disabled={unsupported}
          spellCheck={false}
          className="font-mono text-[13.5px]"
        />
      </PathPicker>
      {!agent.workingDirectory && !changed && <p className="text-[12.5px] text-ink-500">{copy.folder.empty}</p>}
      {unsupported && runtime && <p role="note" className="text-[12.5px] font-bold text-ink-700">{copy.folder.unsupported(runtime.name)}</p>}
      <FieldError message={error} />
      {!error && <ErrorAlert error={update.error} />}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button type="submit" size="sm" disabled={!changed || update.isPending}>
          {copy.folder.save}
        </Button>
        {agent.workingDirectory && (
          <Button type="button" size="sm" variant="ghost" disabled={update.isPending} onClick={() => save(null)}>
            {copy.folder.clear}
          </Button>
        )}
        <Saved show={saved && !changed} />
      </div>
    </form>
  )
}

// "Use my own CLI configuration": it runs as it does in the terminal. Saved as soon as it is switched; what it turns on
// is said in plain words, for the runtime the Agent is on. A runtime that always runs with the person's own login and
// settings (the real HOME, and no configuration of Loop Now's to run with instead: Grok, Antigravity, local ACP commands)
// shows it on and locked, and says the switch does not change it.
function LocalConfigField({ agent, runtime }: { agent: Schemas['Agent']; runtime: RuntimeDefinition | undefined }) {
  const update = useUpdateAgent(agent.id)
  const id = useId()
  const [saved, setSaved] = useState(false)
  const always = runtime !== undefined && !runtime.capabilities.localConfig && runtime.capabilities.realHome
  const unsupported = runtime !== undefined && !runtime.capabilities.localConfig && !always
  const items = (runtime && copy.localConfig.turnsOn[runtime.id]) ?? copy.localConfig.generic
  const on = agent.useLocalConfig || always
  // What the permission mode does not hold back with this on (the person's own Pi extensions), said whether it is on or off.
  const approvals = runtime && runtime.capabilities.localConfig ? copy.localConfig.approvalsByRuntime[runtime.id] : undefined
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <Switch
          id={id}
          checked={on}
          disabled={unsupported || always || update.isPending}
          aria-describedby={`${id}-state`}
          onCheckedChange={(next) => {
            setSaved(false)
            update.mutate({ useLocalConfig: next }, { onSuccess: () => setSaved(true) })
          }}
        />
        <Label htmlFor={id} className="text-[13.5px] font-semibold">
          {copy.localConfig.label}
        </Label>
        <Saved show={saved} />
      </div>
      <div
        id={`${id}-state`}
        className={cn(
          'flex flex-col gap-1.5 rounded-ticket border px-3.5 py-2.5',
          on
            ? 'border-hairline-strong bg-tint-yellow'
            : 'border-hairline bg-surface-subtle',
        )}
      >
        {always && runtime ? (
          <p className="text-[12.5px] font-medium text-ink-700">{copy.localConfig.alwaysOwn(runtime.name)}</p>
        ) : unsupported && runtime ? (
          <p className="text-[12.5px] font-medium text-ink-700">{copy.localConfig.unsupported(runtime.name)}</p>
        ) : on ? (
          <>
            <p className="text-[13px] font-semibold">{copy.localConfig.onIntro}</p>
            <ul className="flex flex-col gap-1 pl-1">
              {items.map((item) => (
                <li key={item} className="flex items-start gap-2 text-[13px]">
                  <CheckIcon aria-hidden="true" className="mt-1 size-3.5 shrink-0 text-green-text" strokeWidth={3.4} />
                  {item}
                </li>
              ))}
            </ul>
            <p className="text-[12.5px] text-ink-700">{copy.localConfig.alsoKept}</p>
            <p className="text-[12.5px] font-semibold text-pink-text">{copy.localConfig.risk}</p>
          </>
        ) : (
          <p className="text-[12.5px] text-ink-700">{(runtime && copy.localConfig.offByRuntime[runtime.id]) ?? copy.localConfig.off}</p>
        )}
        {approvals && (
          <p role="note" className="text-[12.5px] font-semibold text-pink-text">
            {approvals}
          </p>
        )}
      </div>
      <ErrorAlert error={update.error} />
    </div>
  )
}

// The page of the Claude in Chrome extension, the one Claude Code itself links to.
const chromeExtensionUrl = 'https://claude.ai/chrome'

// "Can use Chrome": the Agent works in the person's own Chrome through the Claude in Chrome extension. Saved as soon as
// it is switched; only runtimes with the chrome capability offer it, and the risk (the person's signed-in sites) and what
// it needs are said in plain words. In Full access the browser actions are allowed without asking, as everything else is.
function ChromeField({ agent, runtime }: { agent: Schemas['Agent']; runtime: RuntimeDefinition | undefined }) {
  const update = useUpdateAgent(agent.id)
  const id = useId()
  const [saved, setSaved] = useState(false)
  const unsupported = runtime !== undefined && !runtime.capabilities.chrome
  const on = agent.chromeAccess && !unsupported
  const fullAccess = effectiveMode(agent.permissionMode, runtime) === 'full'
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <Switch
          id={id}
          checked={on}
          disabled={unsupported || update.isPending}
          aria-describedby={`${id}-state`}
          onCheckedChange={(next) => {
            setSaved(false)
            update.mutate({ chromeAccess: next }, { onSuccess: () => setSaved(true) })
          }}
        />
        <Label htmlFor={id} className="text-[13.5px] font-semibold">
          {copy.chrome.label}
        </Label>
        <Saved show={saved} />
      </div>
      <div
        id={`${id}-state`}
        className={cn(
          'flex flex-col gap-1.5 rounded-ticket border px-3.5 py-2.5',
          on ? 'border-hairline-strong bg-tint-yellow' : 'border-hairline bg-surface-subtle',
        )}
      >
        {unsupported && runtime ? (
          <p className="text-[12.5px] font-medium text-ink-700">{copy.chrome.unsupported(runtime.name)}</p>
        ) : (
          <>
            <p className={cn('text-[13px]', on && 'font-semibold')}>{on ? copy.chrome.on : copy.chrome.off}</p>
            <p className={cn('text-[12.5px]', on ? 'font-semibold text-pink-text' : 'text-ink-700')}>{copy.chrome.risk}</p>
            <p className="text-[12.5px] text-ink-700">{copy.chrome.needs}</p>
            {fullAccess && <p className="text-[12.5px] font-semibold text-ink-700">{copy.chrome.fullAccess}</p>}
            <a
              className="inline-flex w-fit items-center gap-1 text-[12.5px] font-medium text-ink underline"
              href={chromeExtensionUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {copy.chrome.extension}
              <ExternalLinkIcon aria-hidden="true" className="size-3.5" strokeWidth={2.2} />
            </a>
          </>
        )}
      </div>
      <ErrorAlert error={update.error} />
    </div>
  )
}

// Compact permission mode section placed in the General & Model tab, saving immediately on selection.
export function PermissionsSection({ agent }: { agent: Schemas['Agent'] }) {
  const runtime = useRuntimeLookup().get(agent.runtime)
  const update = useUpdateAgent(agent.id)
  const [saved, setSaved] = useState(false)
  return (
    <Section id="permissions" title={t.permissions.title} meta={<Saved show={saved} />}>
      <PermissionModePicker
        variant="compact"
        value={agent.permissionMode}
        runtime={runtime}
        ownConfig={agent.useLocalConfig}
        labelledBy={sectionTitleId('permissions')}
        disabled={update.isPending}
        onChange={(mode) => {
          setSaved(false)
          update.mutate({ permissionMode: mode }, { onSuccess: () => setSaved(true) })
        }}
      />
      <ErrorAlert error={update.error} />
    </Section>
  )
}

// Workspace runtime behavior in the Prompt & Workspace tab: working folder, personal CLI configuration and Chrome.
export function WorkSection({ agent }: { agent: Schemas['Agent'] }) {
  const runtime = useRuntimeLookup().get(agent.runtime)
  return (
    <Section id="work" title={copy.title}>
      <div className="flex flex-col gap-5">
        {agent.importedFrom && (
          <p className="flex flex-col gap-1 rounded-ticket border border-hairline bg-surface-subtle px-3.5 py-2.5 text-[13px]">
            <span className="font-semibold">{copy.importedFrom(t.importing.cli[agent.importedFrom.cli], t.chat.time(agent.importedFrom.importedAt))}</span>
            <span className="font-mono text-[12.5px] [overflow-wrap:anywhere] text-ink-700">{agent.importedFrom.path}</span>
          </p>
        )}
        <FolderField agent={agent} runtime={runtime} />
        <LocalConfigField agent={agent} runtime={runtime} />
        <ChromeField agent={agent} runtime={runtime} />
      </div>
    </Section>
  )
}
