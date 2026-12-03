import { useRef, useState } from 'react'
import { Link, useInRouterContext } from 'react-router'
import { ArrowUpRightIcon, CopyIcon, RefreshCwIcon } from 'lucide-react'
import { useAcpCommands } from '@/api/acp-commands'
import { useRefreshRuntimes } from '@/api/queries'
import { ScrollRuler } from '@/components/PrecisionRuler'
import { Button } from '@/components/ui/button'
import { ErrorAlert } from '@/components/ErrorAlert'
import { t } from '@/i18n'
import { copyText } from '@/lib/clipboard'
import { runtimeProblemText, type RuntimeDefinition, type RuntimeProblem } from '@/lib/runtime'
import { runtimeSettingsPath } from '@/lib/scope'

// The steps to show for a problem, from the commands the server gives for its operating system (RuntimeDefinition.setup): log in when
// logged out or when it lists no models and can't tell its login; install and then log in when it is not installed; otherwise install
// (again).
function setupSteps(runtime: RuntimeDefinition, problem: RuntimeProblem) {
  const copy = t.runtime.picker.setup
  const setup = runtime.setup
  const login = setup?.login ? [{ label: copy.login, command: setup.login }] : []
  if (!setup) return []
  if (problem === 'logged_out' || problem === 'models_unread') return login
  if (!setup.install) return []
  if (problem === 'not_found') return [{ label: copy.install, command: setup.install }, ...login]
  return [{ label: problem === 'version_unsupported' ? copy.update : copy.reinstall, command: setup.install }]
}

// A part of a command the person fills in themselves, written in angle brackets (pi auth login <provider>).
const PLACEHOLDER = /<[^<>\s]+>/

// A runtime that cannot run on this computer: instead of its models, what is wrong, the command to run in a terminal (with a copy
// button) and the vendor's setup page, and a way to check again once it is done. The picker runs nothing itself. version: the one found
// on this computer, for a CLI that is too old.
export function RunnerSetup({ runtime, problem, version = null }: { runtime: RuntimeDefinition; problem: RuntimeProblem; version?: string | null }) {
  const copy = t.runtime.picker.setup
  const refresh = useRefreshRuntimes()
  const scrollRef = useRef<HTMLDivElement>(null)
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scrollRef} className="no-scrollbar grid max-h-[260px] min-h-0 flex-1 content-start gap-2.5 overflow-y-auto py-3 pr-6 pl-3.5 sm:max-h-none">
        <h3 className="font-display text-[15.5px] leading-snug font-semibold tracking-tight text-ink">
          {copy.title(runtime.name)}
        </h3>
        {runtime.acpCommandId ? (
          <AddedCommandProblem commandId={runtime.acpCommandId} runtime={runtime} problem={problem} version={version} />
        ) : (
          <p className="text-[13.5px] leading-relaxed text-ink-700">{runtimeProblemText(runtime, problem, version)}</p>
        )}
        <SetupCommands runtime={runtime} problem={problem} />
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-t border-hairline pt-2.5">
          <Button type="button" variant="secondary" size="xs" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
            <RefreshCwIcon aria-hidden="true" />
            {refresh.isPending ? copy.rechecking : copy.recheck}
          </Button>
          <p className="text-[12px] text-ink-500">{copy.locked(runtime.name)}</p>
        </div>
        <ErrorAlert error={refresh.error} />
      </div>
      <ScrollRuler targetRef={scrollRef} label={copy.title(runtime.name)} tickCount={11} className="inset-y-2 right-1" />
    </div>
  )
}

// The commands that fix a problem, each with a copy button, and the vendor's setup page: in the runner picker's setup panel and under a
// runtime's problem in global settings, so both say the same.
export function SetupCommands({ runtime, problem }: { runtime: RuntimeDefinition; problem: RuntimeProblem }) {
  const copy = t.runtime.picker.setup
  // The command whose copy button was used last.
  const [copied, setCopied] = useState<string | null>(null)
  const steps = setupSteps(runtime, problem)
  const docs = runtime.setup?.docsUrl
  return (
    <>
      {steps.map((step) => (
        <div key={step.command} className="grid gap-1">
          <p className="text-[11.5px] font-medium text-ink-500">{step.label}</p>
          <div className="flex min-w-0 items-center gap-2 rounded-input border border-hairline bg-code-bg py-1 pr-1.5 pl-2.5">
            <span aria-hidden="true" className="font-mono text-[12px] font-semibold text-ink-500">
              $
            </span>
            <code className="min-w-0 flex-1 py-0.5 font-mono text-[12px] leading-snug whitespace-pre-wrap text-code-fg [overflow-wrap:anywhere]">{step.command}</code>
            <Button
              type="button"
              size="xs"
              onClick={() => void copyText(step.command).then((done) => setCopied(done ? step.command : null))}
            >
              <CopyIcon aria-hidden="true" />
              {copied === step.command ? copy.copied : copy.copy}
            </Button>
          </div>
          {PLACEHOLDER.test(step.command) && <p className="text-[11.5px] text-ink-500">{copy.placeholder}</p>}
        </div>
      ))}
      {docs && (
        <a
          href={docs}
          target="_blank"
          rel="noreferrer"
          className="inline-flex w-fit items-center gap-1 text-[12.5px] font-medium text-ink underline decoration-hairline-strong decoration-1 underline-offset-4 hover:decoration-ink"
        >
          {copy.docs}
          <ArrowUpRightIcon aria-hidden="true" className="size-3.5" />
        </a>
      )}
    </>
  )
}

// A local ACP command a person added: its program not found is said with the command as entered (the server gives no setup commands for
// it), with a link to where it is edited.
function AddedCommandProblem({ commandId, runtime, problem, version }: { commandId: string; runtime: RuntimeDefinition; problem: RuntimeProblem; version: string | null }) {
  const command = useAcpCommands().data?.commands.find((candidate) => candidate.id === commandId)
  const routed = useInRouterContext()
  const linkClass =
    'inline-flex w-fit items-center gap-1 text-[12.5px] font-medium text-ink underline decoration-hairline-strong decoration-1 underline-offset-4 hover:decoration-ink'
  const label = t.runtime.picker.setup.editCommand
  return (
    <>
      <p className="text-[12.5px] leading-relaxed text-ink-700">{problem === 'not_found' ? t.runtime.commands.notFoundNote(command?.command ?? runtime.name) : runtimeProblemText(runtime, problem, version)}</p>
      {routed ? (
        <Link to={runtimeSettingsPath} className={linkClass}>
          {label}
        </Link>
      ) : (
        <a href={runtimeSettingsPath} className={linkClass}>
          {label}
        </a>
      )}
    </>
  )
}
