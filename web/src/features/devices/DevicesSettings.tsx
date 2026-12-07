import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  LoaderCircleIcon,
  LogInIcon,
  LogOutIcon,
  PencilIcon,
  PlusIcon,
  SmartphoneIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react'
import type { Schemas } from '@/api/client'
import {
  deviceKeys,
  useCancelRelaySignIn,
  useComputer,
  useDevices,
  useNotificationSettings,
  useRefreshRelayAccount,
  useRelayAccount,
  useReleaseTunnelAddress,
  useRemoteAccess,
  useRemoveDevice,
  useRenameDevice,
  useSignOutRelayAccount,
  useStartRelaySignIn,
  useTunnel,
  useUpdateComputer,
  useUpdateNotificationSettings,
  useUpdateRemoteAccess,
  useUpdateTunnel,
} from '@/api/devices'
import { useContextInfo } from '@/api/queries'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { ErrorAlert } from '@/components/ErrorAlert'
import { PageBody } from '@/components/Sheet'
import { SheetSection } from '@/components/SheetSections'
import { StickyNote } from '@/components/StickyNote'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { t } from '@/i18n'
import { copyText } from '@/lib/clipboard'
import { fieldError } from '@/lib/errors'
import { useCopiedFlag } from '@/lib/use-copied-flag'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import { DeviceTerminalLine } from '@/features/terminal/DeviceTerminalLine'
import { accountIdentity } from './account-identity'
import { AddDeviceDialog } from './AddDeviceDialog'
import { isAllowedRelaySignInUrl, reserveRelaySignInWindow } from './relayWindow'

const remoteStateTone = (state: Schemas['RemoteAccess']['state']) =>
  state === 'listening' ? 'success' : state === 'failed' ? 'danger' : 'neutral'

const tunnelStateTone = (state: Schemas['Tunnel']['state']) => {
  switch (state) {
    case 'online':
      return 'success'
    case 'failed':
      return 'danger'
    case 'starting':
    case 'downloading':
    case 'connecting':
      return 'busy'
    default:
      return 'neutral'
  }
}

const isTunnelBusy = (state: Schemas['Tunnel']['state']) =>
  state === 'starting' || state === 'downloading' || state === 'connecting'

function parsePort(raw: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim()
  if (trimmed === '') return { ok: true, value: null }
  if (!/^\d+$/.test(trimmed)) return { ok: false }
  const n = Number(trimmed)
  if (!Number.isInteger(n) || n < 1 || n > 65535) return { ok: false }
  return { ok: true, value: n }
}

function ComputerNameSection({ computer, loadError }: { computer: Schemas['Computer'] | undefined; loadError: unknown }) {
  const copy = t.devices.computer
  const update = useUpdateComputer()
  const inputId = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const [savedNotice, setSavedNotice] = useState(false)

  const savedName = computer?.name ?? ''
  const value = draft ?? savedName
  const trimmed = value.trim()
  const dirty = draft !== null && (trimmed === '' ? computer?.custom === true : trimmed !== savedName)
  const serverNameError = fieldError(update.error, 'name')

  const save = (event: FormEvent) => {
    event.preventDefault()
    if (!computer || !dirty || update.isPending) return
    setSavedNotice(false)
    update.mutate(
      { name: trimmed === '' ? null : trimmed },
      {
        onSuccess: () => {
          setDraft(null)
          setSavedNotice(true)
        },
      },
    )
  }

  const resetToDefault = () => {
    if (!computer?.custom || update.isPending) return
    setSavedNotice(false)
    update.mutate(
      { name: null },
      {
        onSuccess: () => {
          setDraft(null)
          setSavedNotice(true)
        },
      },
    )
  }

  const hint =
    computer && computer.defaultName
      ? computer.custom
        ? copy.defaultHint(computer.defaultName)
        : copy.usingDefault
      : null

  return (
    <SheetSection id="settings-computer-name" titleId="settings-computer-name-title" index={0} title={copy.title}>
      <div className="grid gap-4">
        <p className="text-[14.5px] leading-[1.65] text-ink-700">{copy.intro}</p>
        <ErrorAlert error={loadError} />

        {computer && (
          <form className="grid gap-1.5" onSubmit={save} noValidate>
            <Label htmlFor={inputId} className="text-[14px] font-medium text-ink-700">
              {copy.label}
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={inputId}
                type="text"
                maxLength={64}
                placeholder={computer.defaultName || copy.placeholder}
                value={value}
                disabled={update.isPending}
                aria-invalid={serverNameError ? true : undefined}
                aria-describedby={hint ? `${inputId}-hint` : undefined}
                onChange={(event) => {
                  setDraft(event.target.value)
                  setSavedNotice(false)
                  if (update.error) update.reset()
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && draft !== null) {
                    setDraft(null)
                    if (update.error) update.reset()
                  }
                }}
                className="min-w-[200px] max-w-[320px] flex-1"
              />
              <Button type="submit" size="sm" variant="secondary" disabled={!dirty || update.isPending}>
                {update.isPending ? t.common.saving : copy.save}
              </Button>
              {computer.custom && (
                <Button type="button" size="sm" variant="ghost" disabled={update.isPending} onClick={resetToDefault}>
                  {copy.reset}
                </Button>
              )}
              {savedNotice && !dirty && !update.isPending && (
                <span role="status" className="inline-flex items-center gap-1 text-[13.5px] font-medium text-green-text">
                  <CheckIcon aria-hidden="true" className="size-3.5" />
                  {copy.saved}
                </span>
              )}
            </div>
            {serverNameError && (
              <p role="alert" className="text-[13.5px] font-medium text-red-text">
                {serverNameError}
              </p>
            )}
            {hint && (
              <p id={`${inputId}-hint`} className="text-[13.5px] text-ink-500">
                {hint}
              </p>
            )}
          </form>
        )}

        {!serverNameError && <ErrorAlert error={update.error} />}
      </div>
    </SheetSection>
  )
}

function RelayAccountSection({
  account,
  loadError,
  phoneAccessOff,
  justSignedIn,
  turningOnPhoneAccess,
  phoneAccessError,
  onTurnOnPhoneAccess,
  onSignOutStart,
}: {
  account: Schemas['RelayAccount'] | undefined
  loadError: unknown
  phoneAccessOff: boolean
  justSignedIn: boolean
  turningOnPhoneAccess: boolean
  phoneAccessError: unknown
  onTurnOnPhoneAccess: () => void
  onSignOutStart: () => void
}) {
  const copy = t.devices.account
  const startSignIn = useStartRelaySignIn()
  const cancelSignIn = useCancelRelaySignIn()
  const signOut = useSignOutRelayAccount()
  const { mutate: refreshAccount } = useRefreshRelayAccount()
  const identity = accountIdentity(account)

  // Opening this page asks the relay again for the account's name and email (once per visit; best effort).
  const refreshedRef = useRef(false)
  const signedIn = account?.signedIn === true
  useEffect(() => {
    if (!signedIn || refreshedRef.current) return
    refreshedRef.current = true
    refreshAccount()
  }, [signedIn, refreshAccount])

  const popupRef = useRef<ReturnType<typeof reserveRelaySignInWindow> | null>(null)
  const [popupBlocked, setPopupBlocked] = useState(false)
  const [copiedSignIn, flashCopiedSignIn, clearCopiedSignIn] = useCopiedFlag()
  const signInLinkId = useId()
  const signOutHintId = useId()

  useEffect(() => () => popupRef.current?.closeUnused(), [])

  const signIn = account?.signIn ?? null
  const expiresAtMs = signIn ? Date.parse(signIn.expiresAt) : null
  const now = useNow(1000, expiresAtMs !== null)
  const remainingMs = expiresAtMs !== null ? Math.max(0, expiresAtMs - now) : 0
  const signInHref = signIn && isAllowedRelaySignInUrl(signIn.url) ? signIn.url : undefined

  const handleStartSignIn = () => {
    setPopupBlocked(false)
    clearCopiedSignIn()
    cancelSignIn.reset()
    signOut.reset()
    popupRef.current?.closeUnused()
    const target = reserveRelaySignInWindow()
    popupRef.current = target
    startSignIn.mutate(undefined, {
      onSuccess: (created) => {
        if (!target.navigate(created.url)) setPopupBlocked(true)
      },
      onError: () => target.closeUnused(),
    })
  }

  const handleCancelSignIn = () => {
    popupRef.current?.closeUnused()
    setPopupBlocked(false)
    cancelSignIn.mutate()
  }

  const handleCopySignInLink = async () => {
    if (!signIn) return
    if (await copyText(signIn.url)) {
      flashCopiedSignIn()
    }
  }

  return (
    <SheetSection id="settings-relay-account" titleId="settings-relay-account-title" index={1} title={copy.title}>
      <div className="grid gap-4">
        <p className="text-[14.5px] leading-[1.65] text-ink-700">{copy.intro}</p>
        <ErrorAlert error={loadError} />

        {account?.signedIn && (
          <div className="grid gap-3 border-t border-hairline pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Badge tone="success">{copy.signedIn}</Badge>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={signOut.isPending}
                aria-describedby={signOutHintId}
                onClick={() => {
                  onSignOutStart()
                  signOut.mutate()
                }}
              >
                <LogOutIcon aria-hidden="true" />
                {signOut.isPending ? copy.signingOut : copy.signOut}
              </Button>
            </div>

            {phoneAccessOff && (
              <Alert
                variant="warning"
                role="status"
                data-phone-access-notice={justSignedIn ? 'just-signed-in' : 'persistent'}
                className={cn(
                  'min-w-0',
                  justSignedIn && 'border-pink-text/60 ring-1 ring-pink-text/25 shadow-surface',
                )}
              >
                <TriangleAlertIcon aria-hidden="true" className="text-pink-text!" />
                <AlertTitle className="text-[14.5px] leading-[1.45] text-ink">
                  {justSignedIn ? copy.phoneAccessOffJustSignedInTitle : copy.phoneAccessOffTitle}
                </AlertTitle>
                <AlertDescription className="grid min-w-0 gap-3 pt-1 text-ink-700">
                  <p className="mb-0! text-[14px] leading-[1.6]">
                    {justSignedIn ? copy.phoneAccessOffJustSignedInBody : copy.phoneAccessOffBody}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={justSignedIn ? 'default' : 'secondary'}
                      disabled={turningOnPhoneAccess}
                      onClick={onTurnOnPhoneAccess}
                    >
                      {turningOnPhoneAccess ? (
                        <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
                      ) : (
                        <SmartphoneIcon aria-hidden="true" />
                      )}
                      {turningOnPhoneAccess ? copy.turningOnPhoneAccess : copy.turnOnPhoneAccess}
                    </Button>
                  </div>
                  <ErrorAlert error={phoneAccessError} />
                </AlertDescription>
              </Alert>
            )}

            <dl className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-x-4 gap-y-2 text-[13.5px]">
              <div className="flex min-w-0 flex-col gap-0.5">
                <dt className="text-ink-500">{copy.signedInAs}</dt>
                <dd className="min-w-0 break-words text-ink" data-account-identity>
                  <bdi className="font-semibold">{identity.name ?? identity.email ?? copy.title}</bdi>
                  {identity.name && identity.email && (
                    <span className="block text-ink-700">
                      <bdi>{identity.email}</bdi>
                    </span>
                  )}
                </dd>
              </div>
              {account.accountId && (
                <div className="flex flex-col gap-0.5">
                  <dt className="text-ink-500">{copy.accountId}</dt>
                  <dd className="font-mono break-all text-ink select-all">{account.accountId}</dd>
                </div>
              )}
              {account.signedInAt && (
                <div className="flex flex-col gap-0.5">
                  <dt className="text-ink-500">{copy.signedInAt}</dt>
                  <dd className="font-mono text-ink-700">{t.common.time(account.signedInAt)}</dd>
                </div>
              )}
              <div className="flex flex-col gap-0.5">
                <dt className="text-ink-500">{copy.relayUrl}</dt>
                <dd className="font-mono break-all text-ink-700">{account.relayUrl}</dd>
              </div>
            </dl>

            <p id={signOutHintId} className="text-[13.5px] leading-[1.6] text-ink-500">
              {copy.signOutHint}
            </p>
          </div>
        )}

        {account && !account.signedIn && signIn && (
          <Alert variant="info" role="status" className="min-w-0">
            <AlertTitle className="flex items-center gap-2">
              <LoaderCircleIcon aria-hidden="true" className="size-4 shrink-0 animate-spin text-riso-blue" />
              <span>{copy.waitingTitle}</span>
            </AlertTitle>
            <AlertDescription className="grid min-w-0 gap-3 pt-1">
              <p className="mb-0! text-[14.5px] leading-[1.6] text-ink-700">{copy.waitingBody}</p>
              <p className="mb-0! font-mono text-[13.5px] text-ink-700 tabular-nums">
                {remainingMs > 0 ? copy.expiresIn(remainingMs) : copy.expiredWaiting}
              </p>
              {popupBlocked && <p className="mb-0! text-[14px] font-semibold text-ink">{copy.popupBlocked}</p>}

              <div className="grid gap-1.5">
                <span id={signInLinkId} className="text-[13px] font-medium text-ink-500">
                  {copy.signInLinkLabel}
                </span>
                <div className="flex items-center gap-2 rounded-input border border-code-border bg-code-bg py-1.5 pr-2 pl-2.5">
                  <code
                    aria-labelledby={signInLinkId}
                    className="min-w-0 flex-1 font-mono text-[13px] break-all text-code-fg select-all"
                  >
                    {signIn.url}
                  </code>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    className="shrink-0"
                    onClick={() => void handleCopySignInLink()}
                  >
                    {copiedSignIn ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
                    {copiedSignIn ? t.common.copied : copy.copySignInLink}
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {signInHref && (
                  <Button asChild size="sm" variant="secondary">
                    <a
                      href={signInHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        popupRef.current?.closeUnused()
                        setPopupBlocked(false)
                      }}
                    >
                      <ExternalLinkIcon aria-hidden="true" />
                      {copy.openSignInPage}
                    </a>
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={cancelSignIn.isPending}
                  onClick={handleCancelSignIn}
                >
                  {cancelSignIn.isPending ? copy.cancellingSignIn : copy.cancelSignIn}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}

        {account && !account.signedIn && !signIn && (
          <div className="grid gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" disabled={startSignIn.isPending} onClick={handleStartSignIn}>
                <LogInIcon aria-hidden="true" />
                {startSignIn.isPending ? copy.startingSignIn : copy.signIn}
              </Button>
              <span className="font-mono text-[13px] text-ink-500">{account.relayUrl}</span>
            </div>

            {account.error && (
              <Alert variant="error" role="alert">
                <AlertTitle>{copy.lastSignInError}</AlertTitle>
                <AlertDescription className="font-mono text-[14px] break-words">{account.error}</AlertDescription>
              </Alert>
            )}
          </div>
        )}

        <ErrorAlert error={startSignIn.error ?? cancelSignIn.error ?? signOut.error} />
      </div>
    </SheetSection>
  )
}

function TunnelSection({
  account,
  tunnel,
  loadError,
  updating,
  updateError,
  onToggle,
  onRequestRelease,
  releasing,
}: {
  account: Schemas['RelayAccount'] | undefined
  tunnel: Schemas['Tunnel'] | undefined
  loadError: unknown
  updating: boolean
  updateError: unknown
  onToggle: (enabled: boolean) => void
  onRequestRelease: () => void
  releasing: boolean
}) {
  const copy = t.devices.tunnel
  const switchId = useId()
  const [copiedUrl, flashCopiedUrl] = useCopiedFlag()

  const retryAtMs = tunnel?.retryAt ? Date.parse(tunnel.retryAt) : null
  const now = useNow(1000, retryAtMs !== null)
  const retryRemainingMs = retryAtMs !== null ? Math.max(0, retryAtMs - now) : 0

  const signedIn = account?.signedIn === true
  // Even when signed out (e.g. relay returned 401 while the switch stayed on), allow turning the switch off.
  const switchDisabled = updating || (!signedIn && !tunnel?.enabled)

  const copyPublicUrl = async () => {
    if (!tunnel?.url) return
    if (await copyText(tunnel.url)) {
      flashCopiedUrl()
    }
  }

  const download = tunnel?.state === 'downloading' ? tunnel.download : null
  const downloadPercent =
    download && download.totalBytes && download.totalBytes > 0
      ? Math.min(100, Math.round((download.receivedBytes / download.totalBytes) * 100))
      : null

  return (
    <SheetSection id="settings-tunnel" titleId="settings-tunnel-title" index={2} title={copy.title}>
      <div className="grid gap-4">
        <p className="text-[14.5px] leading-[1.65] text-ink-700">{copy.intro}</p>
        <ErrorAlert error={loadError} />

        {tunnel && (
          <>
            <div className="flex items-center gap-4 border-y border-hairline px-1 py-3">
              <div className="grid min-w-0 flex-1 gap-0.5 leading-[1.5]">
                <label htmlFor={switchId} className="cursor-pointer text-[15px] font-semibold">
                  {copy.switchLabel}
                </label>
                <p id={`${switchId}-description`} className="text-[13.5px] text-ink-700">
                  {!signedIn && !tunnel.enabled ? copy.signInFirst : copy.switchDescription}
                </p>
              </div>
              <Switch
                id={switchId}
                checked={tunnel.enabled}
                disabled={switchDisabled}
                aria-describedby={`${switchId}-description`}
                onCheckedChange={onToggle}
              />
              <span aria-hidden="true" className="-ml-2 w-6 text-[13px] font-medium text-ink-700">
                {tunnel.enabled ? copy.on : copy.off}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Badge tone={tunnelStateTone(tunnel.state)}>
                {isTunnelBusy(tunnel.state) && <LoaderCircleIcon aria-hidden="true" className="animate-spin" />}
                {copy.state[tunnel.state]}
              </Badge>

              {tunnel.url && (
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <span className="text-[13.5px] text-ink-500">
                    {tunnel.state === 'online' ? copy.publicAddress : copy.reservedAddress}
                  </span>
                  <code className="font-mono text-[14px] break-all text-ink select-all">{tunnel.url}</code>
                  <Button type="button" size="xs" variant="secondary" onClick={() => void copyPublicUrl()}>
                    {copiedUrl ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
                    {copiedUrl ? t.common.copied : t.common.copy}
                  </Button>
                </div>
              )}
            </div>

            {download && (
              <div className="grid gap-1.5 rounded-card border border-hairline bg-surface-subtle px-3.5 py-2.5">
                <p className="text-[13.5px] font-medium text-ink-700 tabular-nums">
                  {copy.downloadingDetail(download.version, download.receivedBytes, download.totalBytes)}
                </p>
                <div
                  role="progressbar"
                  aria-label={copy.downloadProgressLabel}
                  aria-valuemin={downloadPercent !== null ? 0 : undefined}
                  aria-valuemax={downloadPercent !== null ? 100 : undefined}
                  aria-valuenow={downloadPercent ?? undefined}
                  className="h-2 w-full overflow-hidden rounded-full bg-hairline"
                >
                  <div
                    className={
                      downloadPercent !== null
                        ? 'h-full rounded-full bg-riso-blue transition-[width] duration-200'
                        : 'h-full w-1/3 animate-pulse rounded-full bg-riso-blue'
                    }
                    style={downloadPercent !== null ? { width: `${downloadPercent}%` } : undefined}
                  />
                </div>
              </div>
            )}

            {tunnel.state === 'failed' && (
              <Alert variant="error" role="alert">
                <AlertDescription className="grid gap-1.5 text-[14px] leading-[1.6]">
                  <p className="mb-0! font-medium">
                    {tunnel.errorCode ? copy.errorCodes[tunnel.errorCode] : copy.errorFallback}
                  </p>
                  {tunnel.error && <p className="mb-0! font-mono text-[13.5px] break-words">{tunnel.error}</p>}
                  {retryAtMs !== null && (
                    <p className="mb-0! font-mono text-[13px] text-ink-700 tabular-nums">
                      {retryRemainingMs > 0 ? copy.retryingIn(retryRemainingMs) : copy.retryingSoon}
                    </p>
                  )}
                </AlertDescription>
              </Alert>
            )}

            {(tunnel.cloudflared || tunnel.hostname) && (
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-hairline pt-3 text-[13.5px] text-ink-500">
                <div className="min-w-0">
                  {tunnel.cloudflared && (
                    <span className="font-mono" title={tunnel.cloudflared.path}>
                      {copy.cloudflaredInfo(tunnel.cloudflared.version, copy.cloudflaredSource[tunnel.cloudflared.source])}
                    </span>
                  )}
                </div>
                {tunnel.hostname && (
                  <div className="flex flex-wrap items-center gap-2">
                    {!signedIn && <span className="text-[13px] text-ink-500">{copy.releaseNeedsSignIn}</span>}
                    <Button
                      type="button"
                      size="xs"
                      variant="destructive-link"
                      disabled={!signedIn || releasing}
                      onClick={onRequestRelease}
                    >
                      <Trash2Icon aria-hidden="true" />
                      {copy.release}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        <ErrorAlert error={updateError} />
      </div>
    </SheetSection>
  )
}

function PhoneNotificationsSection({
  account,
  settings,
  loadError,
}: {
  account: Schemas['RelayAccount'] | undefined
  settings: Schemas['NotificationSettings'] | undefined
  loadError: unknown
}) {
  const copy = t.devices.notifications
  const update = useUpdateNotificationSettings()
  const switchId = useId()
  const signedIn = account?.signedIn === true

  return (
    <SheetSection id="settings-notifications" titleId="settings-notifications-title" index={3} title={copy.title}>
      <div className="grid gap-4">
        <p className="text-[14.5px] leading-[1.65] text-ink-700">{copy.intro}</p>
        <ErrorAlert error={loadError} />

        {settings && (
          <div className="flex items-center gap-4 border-y border-hairline px-1 py-3">
            <div className="grid min-w-0 flex-1 gap-0.5 leading-[1.5]">
              <label htmlFor={switchId} className="cursor-pointer text-[15px] font-semibold">
                {copy.switchLabel}
              </label>
              <p id={`${switchId}-description`} className="text-[13.5px] text-ink-700">
                {signedIn ? copy.switchDescription : copy.signInFirst}
              </p>
            </div>
            <Switch
              id={switchId}
              checked={settings.enabled}
              disabled={update.isPending}
              aria-describedby={`${switchId}-description`}
              onCheckedChange={(enabled) => update.mutate({ enabled })}
            />
            <span aria-hidden="true" className="-ml-2 w-6 text-[13px] font-medium text-ink-700">
              {settings.enabled ? copy.on : copy.off}
            </span>
          </div>
        )}

        <ErrorAlert error={update.error} />
      </div>
    </SheetSection>
  )
}

function DeviceRow({
  device,
  onRemove,
}: {
  device: Schemas['Device']
  onRemove: (device: Schemas['Device']) => void
}) {
  const copy = t.devices.list
  const rename = useRenameDevice()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(device.name)
  const [nameError, setNameError] = useState<string | null>(null)
  const inputId = useId()

  const startEdit = () => {
    setDraft(device.name)
    setNameError(null)
    rename.reset()
    setEditing(true)
  }

  const cancelEdit = () => {
    setEditing(false)
    setNameError(null)
    rename.reset()
  }

  const saveEdit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = draft.trim()
    if (!trimmed) {
      setNameError(copy.nameEmpty)
      return
    }
    if (trimmed === device.name) {
      setEditing(false)
      return
    }
    setNameError(null)
    rename.mutate(
      { deviceId: device.id, name: trimmed },
      {
        onSuccess: () => setEditing(false),
      },
    )
  }

  const serverFieldError = fieldError(rename.error, 'name')

  return (
    <li className="flex flex-col gap-2.5 border-b border-hairline px-1 py-3.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SmartphoneIcon aria-hidden="true" className="size-4 shrink-0 text-ink-500" />
        {editing ? (
          <form className="flex min-w-0 flex-1 flex-wrap items-center gap-2" onSubmit={saveEdit} noValidate>
            <Label htmlFor={inputId} className="sr-only">
              {copy.nameLabel}
            </Label>
            <Input
              id={inputId}
              value={draft}
              maxLength={64}
              autoFocus
              disabled={rename.isPending}
              aria-invalid={nameError || serverFieldError ? true : undefined}
              onChange={(event) => {
                setDraft(event.target.value)
                setNameError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') cancelEdit()
              }}
              className="h-8 min-w-[160px] flex-1"
            />
            <Button type="submit" size="xs" disabled={rename.isPending}>
              {rename.isPending ? t.common.saving : t.common.save}
            </Button>
            <Button type="button" size="xs" variant="secondary" disabled={rename.isPending} onClick={cancelEdit}>
              {t.common.cancel}
            </Button>
          </form>
        ) : (
          <>
            <span className="min-w-0 flex-1 text-[15px] font-semibold [overflow-wrap:anywhere]">{device.name}</span>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label={copy.renameLabel(device.name)}
                onClick={startEdit}
              >
                <PencilIcon aria-hidden="true" />
                {copy.rename}
              </Button>
              <Button
                type="button"
                variant="destructive-link"
                size="xs"
                aria-label={copy.removeLabel(device.name)}
                onClick={() => onRemove(device)}
              >
                <Trash2Icon aria-hidden="true" />
                {copy.remove}
              </Button>
            </div>
          </>
        )}
      </div>

      {editing && (nameError || serverFieldError) && (
        <p role="alert" className="text-[13.5px] font-medium text-red-text">
          {nameError ?? serverFieldError}
        </p>
      )}
      {editing && !serverFieldError && <ErrorAlert error={rename.error} />}

      <dl className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-x-4 gap-y-1.5 pl-7 text-[13.5px]">
        <div className="flex flex-col gap-0.5">
          <dt className="text-ink-500">{copy.createdAt}</dt>
          <dd className="font-mono text-ink-700">{t.common.time(device.createdAt)}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-ink-500">{copy.lastSeenAt}</dt>
          <dd className="font-mono text-ink-700">{t.common.time(device.lastSeenAt)}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-ink-500">{copy.lastAddress}</dt>
          <dd className="font-mono break-all text-ink-700">{device.lastAddress ?? copy.unknownAddress}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-ink-500">{copy.expiresAt}</dt>
          <dd className="font-mono text-ink-700">{t.common.time(device.expiresAt)}</dd>
        </div>
      </dl>
      <DeviceTerminalLine device={device} />
    </li>
  )
}

// Global settings -> Remote access: manages the Loop Now relay account, Cloudflare tunnel ("Allow access from phones"),
// paired devices with QR pairing, and the underlying remote-door listener ("Port for other devices").
// On the remote door itself (Context.door !== 'local'), management endpoints are local-only, so this view shows a plain notice instead
// of calling them.
export function DevicesSettings() {
  const queryClient = useQueryClient()
  const context = useContextInfo()
  const isRemoteDoor = context.data?.door !== undefined && context.data.door !== 'local'
  const canManage = context.data?.door === 'local'

  const computerQuery = useComputer(canManage)
  const relayAccount = useRelayAccount(canManage)
  const tunnelQuery = useTunnel(canManage)
  const updateTunnel = useUpdateTunnel()
  const notificationSettings = useNotificationSettings(canManage)
  const releaseTunnel = useReleaseTunnelAddress()
  const remoteAccess = useRemoteAccess(canManage)
  const updateRemote = useUpdateRemoteAccess()
  const devices = useDevices(canManage)
  const removeDevice = useRemoveDevice()

  const switchId = useId()
  const portInputId = useId()
  const [portDraft, setPortDraft] = useState<string | null>(null)
  const [portError, setPortError] = useState<string | null>(null)
  const [copiedUrl, flashCopiedUrl] = useCopiedFlag()
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<Schemas['Device'] | null>(null)
  const [releasingAddress, setReleasingAddress] = useState(false)
  const [tunnelToggleSource, setTunnelToggleSource] = useState<'notice' | 'switch' | null>(null)

  const signedIn = relayAccount.data?.signedIn
  const tunnelEnabled = tunnelQuery.data?.enabled
  const [trackedSignedIn, setTrackedSignedIn] = useState<boolean | undefined>(signedIn)
  const [justSignedIn, setJustSignedIn] = useState(false)
  if (signedIn !== undefined && signedIn !== trackedSignedIn) {
    if (trackedSignedIn === false && signedIn === true && tunnelEnabled !== true) {
      setJustSignedIn(true)
    } else if (signedIn === false) {
      setJustSignedIn(false)
    }
    setTrackedSignedIn(signedIn)
  }
  if (justSignedIn && tunnelEnabled === true) {
    setJustSignedIn(false)
  }

  // Keep tunnel, remote-door and account computer-list queries in sync when background sign-in finishes or tunnel state transitions while polling.
  const prevSignedIn = useRef<boolean | undefined>(undefined)
  useEffect(() => {
    const signedIn = relayAccount.data?.signedIn
    if (prevSignedIn.current === false && signedIn === true) {
      void queryClient.invalidateQueries({ queryKey: deviceKeys.tunnel })
      void queryClient.invalidateQueries({ queryKey: deviceKeys.remoteAccess })
      void queryClient.invalidateQueries({ queryKey: deviceKeys.relayHosts })
      void queryClient.invalidateQueries({ queryKey: deviceKeys.relayOpenLink })
    }
    prevSignedIn.current = signedIn
  }, [relayAccount.data?.signedIn, queryClient])

  const prevTunnelKey = useRef<string | null>(null)
  useEffect(() => {
    const tData = tunnelQuery.data
    if (!tData) return
    const nextKey = `${tData.state}:${tData.errorCode ?? ''}`
    const prevKey = prevTunnelKey.current
    prevTunnelKey.current = nextKey
    if (prevKey === null || prevKey === nextKey) return
    if (tData.errorCode === 'signed_out') {
      void queryClient.invalidateQueries({ queryKey: deviceKeys.relayAccount })
    }
    if (tData.state === 'online' || tData.errorCode === 'remote_door_failed') {
      void queryClient.invalidateQueries({ queryKey: deviceKeys.remoteAccess })
    }
    if (tData.state === 'online' || tData.state === 'off' || tData.errorCode === 'signed_out') {
      void queryClient.invalidateQueries({ queryKey: deviceKeys.relayHosts })
      void queryClient.invalidateQueries({ queryKey: deviceKeys.relayOpenLink })
    }
  }, [tunnelQuery.data, queryClient])

  if (isRemoteDoor) {
    return (
      <PageBody width="narrow" innerClassName="flex flex-col gap-6 pb-12">
        <SheetSection id="settings-devices" titleId="settings-devices-title" index={0} title={t.devices.title}>
          <StickyNote>{t.devices.localOnly.body}</StickyNote>
        </SheetSection>
      </PageBody>
    )
  }

  const account = relayAccount.data
  const tunnel = tunnelQuery.data
  const remote = remoteAccess.data
  const savedPortText = remote?.port !== null && remote?.port !== undefined ? String(remote.port) : ''
  const portValue = portDraft ?? savedPortText
  const portDirty = portDraft !== null && portDraft.trim() !== savedPortText
  const serverPortError = fieldError(updateRemote.error, 'port')

  const toggleRemote = (enabled: boolean) => {
    if (!remote) return
    setPortError(null)
    updateRemote.mutate({ enabled, port: remote.port })
  }

  const savePort = (event: FormEvent) => {
    event.preventDefault()
    if (!remote) return
    const parsed = parsePort(portValue)
    if (!parsed.ok) {
      setPortError(t.devices.remote.port.invalid)
      return
    }
    setPortError(null)
    updateRemote.mutate(
      { enabled: remote.enabled, port: parsed.value },
      {
        onSuccess: () => setPortDraft(null),
      },
    )
  }

  const copyAddress = async () => {
    if (!remote?.url) return
    if (await copyText(remote.url)) {
      flashCopiedUrl()
    }
  }

  const deviceList = devices.data?.devices ?? []
  const canAddDevice = remote?.state === 'listening' || tunnel?.state === 'online'
  const tunnelStarting = tunnel?.enabled === true && tunnel.state !== 'online'
  const phoneAccessOff = account?.signedIn === true && tunnel !== undefined && !tunnel.enabled

  const toggleTunnel = (enabled: boolean, source: 'notice' | 'switch') => {
    setTunnelToggleSource(source)
    updateTunnel.mutate({ enabled })
  }

  return (
    <PageBody width="narrow" innerClassName="flex flex-col gap-6 pb-12">
      <ComputerNameSection computer={computerQuery.data} loadError={computerQuery.error} />

      <RelayAccountSection
        account={account}
        loadError={relayAccount.error}
        phoneAccessOff={phoneAccessOff}
        justSignedIn={justSignedIn}
        turningOnPhoneAccess={updateTunnel.isPending}
        phoneAccessError={tunnelToggleSource === 'notice' ? updateTunnel.error : null}
        onTurnOnPhoneAccess={() => toggleTunnel(true, 'notice')}
        onSignOutStart={() => {
          setTunnelToggleSource(null)
          updateTunnel.reset()
        }}
      />

      <TunnelSection
        account={account}
        tunnel={tunnel}
        loadError={tunnelQuery.error}
        updating={updateTunnel.isPending}
        updateError={tunnelToggleSource !== 'notice' ? updateTunnel.error : null}
        onToggle={(enabled) => toggleTunnel(enabled, 'switch')}
        releasing={releaseTunnel.isPending}
        onRequestRelease={() => setReleasingAddress(true)}
      />

      <PhoneNotificationsSection
        account={account}
        settings={notificationSettings.data}
        loadError={notificationSettings.error}
      />

      <SheetSection id="settings-devices" titleId="settings-devices-title" index={4} title={t.devices.list.title}>
        <div className="grid gap-4">
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2.5">
            <p className="min-w-0 flex-[1_1_280px] text-[14.5px] leading-[1.65] text-ink-700">{t.devices.list.intro}</p>
            <Button type="button" disabled={!canAddDevice} onClick={() => setAdding(true)}>
              <PlusIcon aria-hidden="true" />
              {t.devices.list.add}
            </Button>
          </div>

          {remote && !canAddDevice && (
            <p className="text-[13.5px] text-ink-500">{t.devices.list.turnOnFirst}</p>
          )}
          {canAddDevice && tunnelStarting && (
            <p className="text-[13.5px] text-ink-500">{t.devices.list.tunnelStartingHint}</p>
          )}

          <ErrorAlert error={devices.error} />

          {devices.isPending && !devices.data && <p className="text-[14.5px] text-ink-500">{t.common.loading}</p>}

          {devices.isSuccess && deviceList.length === 0 && (
            <p className="text-[14.5px] text-ink-500">{t.devices.list.empty}</p>
          )}

          {deviceList.length > 0 && (
            <ul className="flex flex-col border-t border-hairline-strong">
              {deviceList.map((device) => (
                <DeviceRow key={device.id} device={device} onRemove={setRemoving} />
              ))}
            </ul>
          )}
        </div>
      </SheetSection>

      <SheetSection id="settings-remote-access" titleId="settings-remote-access-title" index={5} title={t.devices.remote.title}>
        <div className="grid gap-4">
          <p className="text-[14.5px] leading-[1.65] text-ink-700">{t.devices.remote.intro}</p>
          <ErrorAlert error={remoteAccess.error} />

          {remote && (
            <>
              <div className="flex items-center gap-4 border-y border-hairline px-1 py-3">
                <div className="grid min-w-0 flex-1 gap-0.5 leading-[1.5]">
                  <label htmlFor={switchId} className="cursor-pointer text-[15px] font-semibold">
                    {t.devices.remote.switchLabel}
                  </label>
                  <p id={`${switchId}-description`} className="text-[13.5px] text-ink-700">
                    {t.devices.remote.switchDescription}
                  </p>
                </div>
                <Switch
                  id={switchId}
                  checked={remote.enabled}
                  disabled={updateRemote.isPending}
                  aria-describedby={`${switchId}-description`}
                  onCheckedChange={toggleRemote}
                />
                <span aria-hidden="true" className="-ml-2 w-6 text-[13px] font-medium text-ink-700">
                  {remote.enabled ? t.devices.remote.on : t.devices.remote.off}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Badge tone={remoteStateTone(remote.state)}>{t.devices.remote.state[remote.state]}</Badge>
                {remote.state === 'listening' && remote.url && (
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <span className="text-[13.5px] text-ink-500">{t.devices.remote.address}</span>
                    <code className="font-mono text-[14px] break-all text-ink select-all">{remote.url}</code>
                    <Button type="button" size="xs" variant="secondary" onClick={() => void copyAddress()}>
                      {copiedUrl ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
                      {copiedUrl ? t.common.copied : t.common.copy}
                    </Button>
                  </div>
                )}
              </div>

              {remote.state === 'failed' && remote.error && (
                <Alert variant="error" role="alert">
                  <AlertDescription className="font-mono text-[14px] break-words">{remote.error}</AlertDescription>
                </Alert>
              )}

              <form className="grid gap-1.5" onSubmit={savePort} noValidate>
                <Label htmlFor={portInputId} className="text-[14px] font-medium text-ink-700">
                  {t.devices.remote.port.label}
                </Label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id={portInputId}
                    type="text"
                    inputMode="numeric"
                    placeholder={t.devices.remote.port.placeholder}
                    value={portValue}
                    disabled={updateRemote.isPending}
                    aria-invalid={portError || serverPortError ? true : undefined}
                    aria-describedby={`${portInputId}-hint`}
                    onChange={(event) => {
                      setPortDraft(event.target.value)
                      setPortError(null)
                    }}
                    className="w-[150px] font-mono"
                  />
                  <Button type="submit" size="sm" variant="secondary" disabled={!portDirty || updateRemote.isPending}>
                    {updateRemote.isPending ? t.common.saving : t.devices.remote.port.save}
                  </Button>
                </div>
                {(portError || serverPortError) && (
                  <p role="alert" className="text-[13.5px] font-medium text-red-text">
                    {portError ?? serverPortError}
                  </p>
                )}
                <p id={`${portInputId}-hint`} className="text-[13.5px] text-ink-500">
                  {t.devices.remote.port.hint}
                </p>
              </form>
            </>
          )}

          {!serverPortError && <ErrorAlert error={updateRemote.error} />}
        </div>
      </SheetSection>

      {adding && <AddDeviceDialog onClose={() => setAdding(false)} />}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={removing ? t.devices.list.removeTitle(removing.name) : ''}
        body={t.devices.list.removeBody}
        confirmLabel={t.devices.list.remove}
        destructive
        irreversible={false}
        onConfirm={() => (removing ? removeDevice.mutateAsync(removing.id) : undefined)}
      />

      <ConfirmDialog
        open={releasingAddress}
        onOpenChange={setReleasingAddress}
        title={t.devices.tunnel.releaseTitle}
        body={tunnel?.url ? t.devices.tunnel.releaseBody(tunnel.url) : t.devices.tunnel.releaseBodyGeneric}
        confirmLabel={t.devices.tunnel.release}
        destructive
        onConfirm={() => releaseTunnel.mutateAsync()}
      />
    </PageBody>
  )
}
