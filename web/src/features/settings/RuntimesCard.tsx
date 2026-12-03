import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ErrorAlert } from '@/components/ErrorAlert'
import type { Schemas } from '@/api/client'
import { useModelProviders, useRefreshRuntimes, useRuntimeDefinitions, useRuntimes } from '@/api/queries'
import { SetupCommands } from '@/components/runner-picker/RunnerSetup'
import { t } from '@/i18n'
import { useAcpCommands } from '@/api/acp-commands'
import { runtimeModelCount, runtimeProblem, runtimeProblemText, useRuntimeLookup, type RuntimeDefinition, type RuntimeProblem } from '@/lib/runtime'
import { AcpCommandsSection } from './AcpCommands'

const text = t.runtime.status
const loginTone = { logged_in: 'success', logged_out: 'warning', unknown: 'neutral' } as const
// A login problem is one command away; the others need installing.
const problemTone = (problem: RuntimeProblem) => (problem === 'logged_out' || problem === 'models_unread' ? 'warning' : 'danger')

// Agent runtimes in global settings: for each CLI installed on this computer (Pi, Claude Code, Codex, ...), check whether it exists,
// whether its version can be read and is supported, and whether it is logged in. Each runtime is in the state the runner picker gives it
// (lib/runtime), said in the same words, with the same commands to fix it.
// The server caches for 30 seconds; “重新检查” (Check again) bypasses the cache. For the login, only the method and the
// subscription type are given; the server doesn't return the email or the organization.
// After the redesign this is the content of one numbered section on the global settings sheet: a row with the description and
// “重新检查” (Check again), with one card per runtime below. The runtimes of the local ACP commands people added are not among those
// cards: they are listed with their commands at the end (AcpCommands.tsx).
export function RuntimesCard() {
  const runtimes = useRuntimes()
  const lookup = useRuntimeLookup()
  const added = new Set(useAcpCommands().data?.commands.map((command) => command.runtime))
  const isAdded = (id: string) => added.has(id) || Boolean(lookup.get(id)?.acpCommandId)
  const definitions = useRuntimeDefinitions().data?.runtimes.filter((definition) => !isAdded(definition.id))
  const refresh = useRefreshRuntimes()
  // The catalog tells a runtime that can't tell its login and lists no models (models_unread), as in the runner picker.
  const catalog = useModelProviders()
  return (
    <div className="grid gap-3.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <p className="min-w-0 flex-[1_1_280px] text-[13.5px] text-ink-700">{definitions && introOf(definitions)}</p>
        <Button
          size="sm"
          variant="secondary"
          className="h-[34px] px-5 text-[13.5px]"
          disabled={refresh.isPending || runtimes.isPending}
          onClick={() => refresh.mutate()}
        >
          {refresh.isPending ? text.refreshing : text.refresh}
        </Button>
      </div>
      <ErrorAlert error={refresh.error ?? runtimes.error} />
      {runtimes.isPending && <p className="text-[13.5px] text-ink-500">{t.common.loading}</p>}
      {runtimes.data?.runtimes.filter((runtime) => !isAdded(runtime.id)).map((runtime) => <RuntimeRow key={runtime.id} runtime={runtime} providers={catalog.data?.providers} />)}
      <AcpCommandsSection />
    </div>
  )
}

// One sentence per runtime: the runtime's own when the copy has one, otherwise that it uses its installation and login here.
function introOf(definitions: readonly RuntimeDefinition[]): string {
  const intro = text.intro
  return definitions
    .map(({ id, name }) => intro.byRuntime[id] ?? intro.local(name))
    .join(intro.separator)
}

function RuntimeRow({ runtime, providers }: { runtime: Schemas['RuntimeStatus']; providers: readonly Schemas['ModelProvider'][] | undefined }) {
  const lookup = useRuntimeLookup()
  const name = lookup.name(runtime.id)
  const definition = lookup.get(runtime.id)
  const problem = runtimeProblem(runtime, runtimeModelCount(providers, { id: runtime.id }))
  const login = runtime.login
  const method = login?.authMethod ? (text.authMethods[login.authMethod] ?? login.authMethod) : null
  const account = login ? [method, login.subscriptionType && text.subscription(login.subscriptionType)].filter(Boolean).join(' · ') : ''
  return (
    // Redesign: a white card with a 2px navy outline and a solid navy offset shadow; the name is in display type, followed by
    // a status pill and the version number in monospace.
    <section aria-label={name} className="flex min-w-0 flex-col gap-2.5 rounded-card border border-hairline-strong bg-surface-control px-[18px] py-3.5 shadow-surface">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
        <span className="font-display-cn text-[18px] leading-snug font-semibold">{name}</span>
        {runtime.version && (
          <span className="text-[12.5px] text-ink-700">
            {text.version} <span className="font-mono text-ink">{runtime.version}</span>
          </span>
        )}
        <span className="ml-auto flex flex-wrap gap-1.5">
          {problem ? (
            <Badge tone={problemTone(problem)}>{t.runtime.picker.problem[problem]}</Badge>
          ) : (
            <>
              <Badge tone="success">{t.runtime.picker.ready}</Badge>
              {login && <Badge tone={loginTone[login.state]}>{text.login[login.state]}</Badge>}
            </>
          )}
        </span>
      </div>
      {(runtime.binaryPath || account) && (
        <dl className="grid grid-cols-[minmax(60px,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13.5px]">
          {runtime.binaryPath && <><dt className="font-medium text-ink-500">{text.path}</dt><dd className="min-w-0 font-mono text-[12.5px] break-all">{runtime.binaryPath}</dd></>}
          {account && <><dt className="font-medium text-ink-500">{text.account}</dt><dd className="min-w-0 break-words">{account}</dd></>}
        </dl>
      )}
      {problem && (
        <Alert variant="warning" role="note" className="text-[13.5px]">
          <AlertDescription className="text-[13.5px] text-ink">{runtimeProblemText({ id: runtime.id, name, minVersion: definition?.minVersion ?? null }, problem, runtime.version)}</AlertDescription>
        </Alert>
      )}
      {problem && definition && (
        <div className="grid gap-2.5">
          <SetupCommands runtime={definition} problem={problem} />
        </div>
      )}
      {!problem && login?.state === 'unknown' && <p className="text-[13px] text-ink-700">{text.unknownLogin}</p>}
      <p className="text-[12px] text-ink-500">{text.checkedAt(t.chat.time(runtime.checkedAt))}</p>
    </section>
  )
}
