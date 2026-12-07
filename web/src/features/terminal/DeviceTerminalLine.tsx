import { useId, useState } from 'react'
import { LoaderCircleIcon, TerminalIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { useSetDeviceTerminalPermission } from '@/api/terminal'
import { ErrorAlert } from '@/components/ErrorAlert'
import { Switch } from '@/components/ui/switch'
import { t } from '@/i18n'
import { canConfirmHere, confirmChange } from './confirm'
import { confirmErrorText, type ConfirmError } from './terminal-text'

// A paired device's line about the terminal: allowed through this computer's Loop Now account, or a switch the person turns on (with the
// confirmation in the Loop Now app) for a device paired with a code; taking it back needs nothing and cuts its terminal at once.
export function DeviceTerminalLine({ device }: { device: Schemas['Device'] }) {
  const copy = t.terminal.device
  const permission = useSetDeviceTerminalPermission()
  const switchId = useId()
  const [confirming, setConfirming] = useState(false)
  const [confirmError, setConfirmError] = useState<ConfirmError | null>(null)
  const inApp = canConfirmHere()

  if (device.terminalAccess === 'account') {
    return (
      <p className="flex items-center gap-2 pl-7 text-[13.5px] font-medium text-green-text">
        <TerminalIcon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2.4} />
        {copy.throughAccount}
      </p>
    )
  }

  const toggle = async (allowed: boolean) => {
    setConfirmError(null)
    permission.reset()
    if (!allowed) {
      permission.mutate({ deviceId: device.id, allowed: false })
      return
    }
    setConfirming(true)
    const result = await confirmChange({ action: 'allow_device_terminal', deviceId: device.id, deviceName: device.name })
    setConfirming(false)
    if ('error' in result) {
      setConfirmError(result.error)
      return
    }
    permission.mutate({ deviceId: device.id, allowed: true, confirmation: result.confirmation })
  }

  const busy = confirming || permission.isPending
  return (
    <div className="grid gap-1.5 pl-7">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <TerminalIcon aria-hidden="true" className="size-3.5 shrink-0 text-ink-500" strokeWidth={2.4} />
        <label htmlFor={switchId} className="cursor-pointer text-[13.5px] font-semibold text-ink">
          {copy.allow}
        </label>
        <Switch
          id={switchId}
          aria-label={copy.allowLabel(device.name)}
          aria-describedby={`${switchId}-hint`}
          checked={device.terminalAllowed}
          disabled={busy || (!device.terminalAllowed && !inApp)}
          onCheckedChange={(next) => void toggle(next)}
        />
        {busy && <LoaderCircleIcon aria-hidden="true" className="size-3.5 animate-spin text-ink-500" />}
      </div>
      <p id={`${switchId}-hint`} className="text-[12.5px] leading-[1.55] text-ink-500">
        {device.pairedVia === 'account' && <>{copy.otherAccount} </>}
        {!device.terminalAllowed && (inApp ? copy.allowHint : copy.needApp)}
      </p>
      {confirming && (
        <p role="status" className="text-[13px] font-medium text-ink">
          {t.terminal.settings.confirming}
        </p>
      )}
      {confirmError && (
        <p role="alert" className="text-[13px] font-medium text-red-text">
          {confirmErrorText(confirmError)}
        </p>
      )}
      <ErrorAlert error={permission.error} />
    </div>
  )
}
