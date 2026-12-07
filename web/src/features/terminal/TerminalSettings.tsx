import { useId, useState } from 'react'
import { Link } from 'react-router'
import { LoaderCircleIcon, MonitorIcon, ShieldCheckIcon, SmartphoneIcon, UserRoundIcon, XIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { useContextInfo } from '@/api/queries'
import { useCloseTerminal, useTerminals, useTerminalSettings, useTerminalUsage, useUpdateTerminalSettings } from '@/api/terminal'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { ErrorAlert } from '@/components/ErrorAlert'
import { PageBody } from '@/components/Sheet'
import { SheetSection } from '@/components/SheetSections'
import { StickyNote } from '@/components/StickyNote'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { canConfirmHere, confirmChange } from './confirm'
import { actorText, confirmErrorText, terminalName, usageText, type ConfirmError } from './terminal-text'

// Settings › Terminal: the switch (turning it on asks for the person's confirmation in the Loop Now app), who may use it, the running
// terminals and the usage record. Only on this computer; a device sees a note.
export function TerminalSettings() {
  const context = useContextInfo()
  const local = context.data?.door === 'local'
  if (context.data && !local) {
    return (
      <PageBody width="narrow" innerClassName="flex flex-col gap-6 pb-12">
        <SheetSection id="settings-terminal" titleId="settings-terminal-title" index={0} title={t.terminal.settings.switchSection}>
          <StickyNote>{t.terminal.settings.remoteOnly}</StickyNote>
        </SheetSection>
      </PageBody>
    )
  }
  if (!context.data) return null
  return <LocalTerminalSettings />
}

function LocalTerminalSettings() {
  const copy = t.terminal.settings
  const settings = useTerminalSettings()
  const update = useUpdateTerminalSettings()
  const enabled = settings.data?.enabled === true
  const terminals = useTerminals(enabled)
  const usage = useTerminalUsage()
  const closeTerminal = useCloseTerminal()
  const switchId = useId()
  const [confirming, setConfirming] = useState(false)
  const [confirmError, setConfirmError] = useState<ConfirmError | null>(null)
  const [turningOff, setTurningOff] = useState(false)
  const inApp = canConfirmHere()

  const s = settings.data
  const running = terminals.data?.terminals.filter((item) => item.state === 'running') ?? []
  const unavailable = s?.unavailable ?? null
  const canTurnOn = s !== undefined && unavailable === null && s.confirmation === 'desktop' && inApp

  const turnOn = async () => {
    setConfirmError(null)
    update.reset()
    setConfirming(true)
    const result = await confirmChange({ action: 'enable_terminal' })
    setConfirming(false)
    if ('error' in result) {
      setConfirmError(result.error)
      return
    }
    update.mutate({ enabled: true, confirmation: result.confirmation })
  }

  const toggle = (next: boolean) => {
    if (next) void turnOn()
    else setTurningOff(true)
  }

  const note = (() => {
    if (!s) return null
    if (unavailable) return { tone: 'red' as const, text: copy.unavailable[unavailable as keyof typeof copy.unavailable] }
    if (s.enabled && s.source === 'configuration') return { tone: 'yellow' as const, text: copy.byConfiguration }
    if (s.enabled) return null
    if (s.confirmation === 'none') return { tone: 'yellow' as const, text: copy.configOnly }
    if (!inApp) return { tone: 'yellow' as const, text: copy.needApp }
    return null
  })()

  return (
    <PageBody width="narrow" innerClassName="flex flex-col gap-6 pb-12">
      <SheetSection id="settings-terminal" titleId="settings-terminal-title" index={0} title={copy.switchSection}>
        <div className="grid gap-4">
          <ErrorAlert error={settings.error} />
          {s && (
            <div className="flex items-center gap-4 border-y border-hairline px-1 py-3">
              <div className="grid min-w-0 flex-1 gap-0.5 leading-[1.5]">
                <label htmlFor={switchId} className="cursor-pointer text-[15px] font-semibold">
                  {copy.switchLabel}
                </label>
                <p id={`${switchId}-description`} className="text-[13.5px] text-ink-700">
                  {copy.switchDescription}
                  {!s.enabled && canTurnOn && <> {copy.confirmHint}</>}
                </p>
              </div>
              {(confirming || update.isPending) && <LoaderCircleIcon aria-hidden="true" className="size-4 shrink-0 animate-spin text-ink-500" />}
              <Switch
                id={switchId}
                checked={s.enabled}
                disabled={confirming || update.isPending || (!s.enabled && !canTurnOn)}
                aria-describedby={`${switchId}-description`}
                onCheckedChange={toggle}
              />
              <span aria-hidden="true" className="-ml-2 w-6 text-[13px] font-medium text-ink-700">
                {s.enabled ? copy.on : copy.off}
              </span>
            </div>
          )}
          {confirming && (
            <p role="status" className="flex items-center gap-2 text-[14px] font-medium text-ink">
              <ShieldCheckIcon aria-hidden="true" className="size-4 text-riso-blue" strokeWidth={2.4} />
              {copy.confirming}
            </p>
          )}
          {confirmError && (
            <p role="alert" className="text-[14px] font-medium text-red-text">
              {confirmErrorText(confirmError)}
            </p>
          )}
          {note && <StickyNote tone={note.tone}>{note.text}</StickyNote>}
          <ErrorAlert error={update.error} />
        </div>
      </SheetSection>

      <SheetSection id="settings-terminal-who" titleId="settings-terminal-who-title" index={1} title={copy.who.title}>
        <ul className="grid gap-2.5 text-[14.5px] leading-[1.6]">
          <WhoItem icon={<MonitorIcon aria-hidden="true" className="size-4" strokeWidth={2.2} />}>{copy.who.computer}</WhoItem>
          <WhoItem icon={<UserRoundIcon aria-hidden="true" className="size-4" strokeWidth={2.2} />}>{copy.who.account}</WhoItem>
          <WhoItem icon={<SmartphoneIcon aria-hidden="true" className="size-4" strokeWidth={2.2} />}>
            {copy.who.code}{' '}
            <Link to="/settings/devices#settings-devices" className="font-semibold text-riso-blue underline underline-offset-2">
              {copy.who.codeLink}
            </Link>
          </WhoItem>
          <WhoItem icon={<XIcon aria-hidden="true" className="size-4" strokeWidth={2.4} />} muted>
            {copy.who.never}
          </WhoItem>
        </ul>
      </SheetSection>

      {enabled && (
        <SheetSection id="settings-terminal-running" titleId="settings-terminal-running-title" index={2} title={copy.running.title}>
          <div className="grid gap-3">
            <ErrorAlert error={terminals.error ?? closeTerminal.error} />
            {terminals.data && running.length === 0 && <p className="text-[14.5px] text-ink-500">{copy.running.empty}</p>}
            {running.length > 0 && (
              <ul className="flex flex-col border-t border-hairline-strong">
                {running.map((terminal) => (
                  <li key={terminal.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-hairline px-1 py-3">
                    <span className="min-w-0 flex-[1_1_160px] truncate text-[15px] font-semibold">{terminalName(terminal)}</span>
                    <dl className="flex flex-[2_1_320px] flex-wrap gap-x-4 gap-y-1 text-[13px]">
                      <div className="flex gap-1.5">
                        <dt className="text-ink-500">{copy.running.openedBy}</dt>
                        <dd className="text-ink-700">{actorText(terminal.openedBy)}</dd>
                      </div>
                      <div className="flex gap-1.5">
                        <dt className="text-ink-500">{copy.running.lastUsed}</dt>
                        <dd className="font-mono text-ink-700">{t.common.time(terminal.lastUsedAt)}</dd>
                      </div>
                      <div className="flex gap-1.5">
                        <dt className="text-ink-500">{copy.running.viewers}</dt>
                        <dd className="font-mono text-ink-700">{terminal.viewers}</dd>
                      </div>
                    </dl>
                    <Button
                      type="button"
                      variant="destructive-link"
                      size="xs"
                      aria-label={copy.running.closeLabel(terminalName(terminal))}
                      disabled={closeTerminal.isPending}
                      onClick={() => closeTerminal.mutate(terminal.id)}
                    >
                      <XIcon aria-hidden="true" />
                      {copy.running.close}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <Button asChild variant="secondary" className="justify-self-start">
              <Link to="/terminal">{copy.running.openPage}</Link>
            </Button>
          </div>
        </SheetSection>
      )}

      <SheetSection id="settings-terminal-usage" titleId="settings-terminal-usage-title" index={enabled ? 3 : 2} title={copy.usage.title}>
        <div className="grid gap-3">
          <p className="text-[14.5px] leading-[1.65] text-ink-700">{copy.usage.intro}</p>
          <ErrorAlert error={usage.error} />
          {usage.data && usage.data.events.length === 0 && <p className="text-[14.5px] text-ink-500">{copy.usage.empty}</p>}
          {usage.data && usage.data.events.length > 0 && (
            <ol className="flex flex-col border-t border-hairline-strong">
              {usage.data.events.map((event) => (
                <UsageRow key={event.id} event={event} />
              ))}
            </ol>
          )}
        </div>
      </SheetSection>

      <ConfirmDialog
        open={turningOff}
        onOpenChange={setTurningOff}
        title={copy.turnOff.title}
        body={copy.turnOff.body(running.length)}
        confirmLabel={copy.turnOff.confirm}
        destructive
        onConfirm={async () => {
          await update.mutateAsync({ enabled: false })
          setTurningOff(false)
        }}
      />
    </PageBody>
  )
}

function WhoItem({ icon, muted, children }: { icon: React.ReactNode; muted?: boolean; children: React.ReactNode }) {
  return (
    <li className={cn('flex gap-2.5', muted ? 'text-ink-500' : 'text-ink')}>
      <span className={cn('mt-[3px] shrink-0', muted ? 'text-ink-500' : 'text-riso-blue')}>{icon}</span>
      <span className="min-w-0">{children}</span>
    </li>
  )
}

function UsageRow({ event }: { event: Schemas['TerminalUsageEvent'] }) {
  const tone = event.kind === 'enabled' || event.kind === 'device_allowed' ? 'bg-riso-blue' : event.kind === 'disabled' || event.kind === 'device_disallowed' ? 'bg-riso-pink' : 'bg-ink-500'
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-0.5 border-b border-hairline px-1 py-2.5 sm:grid-cols-[150px_minmax(0,1fr)_auto]">
      <span className="font-mono text-[12.5px] whitespace-nowrap text-ink-500">{t.common.time(event.at)}</span>
      <span className="flex min-w-0 items-baseline gap-2 text-[14px] text-ink">
        <span aria-hidden="true" className={cn('size-[7px] shrink-0 translate-y-[-1px] rounded-full', tone)} />
        <span className="min-w-0 [overflow-wrap:anywhere]">{usageText(event)}</span>
      </span>
      <span className="col-start-2 text-[13px] text-ink-700 sm:col-start-3 sm:text-right">{actorText(event.by)}</span>
    </li>
  )
}
