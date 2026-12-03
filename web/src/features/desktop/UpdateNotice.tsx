import { useState } from 'react'
import { ArrowDownToLineIcon, RotateCwIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import type { DesktopUpdateInstallResult } from './desktop'
import { useDesktopUpdates } from './update-status'

// In the sidebar's bottom dock of the desktop app: a new version is downloaded and installs on restart. The shell asks first when Agents
// or task steps are working; the app never restarts by itself, and otherwise the version installs when the app next quits.
export function UpdateNotice() {
  const updates = useDesktopUpdates()
  const [restarting, setRestarting] = useState(false)
  if (!updates || updates.view.state !== 'downloaded') return null
  const status = updates.view
  const text = t.shell.update
  const restart = async () => {
    setRestarting(true)
    const result = await updates.install().catch((): DesktopUpdateInstallResult => 'unavailable')
    if (result !== 'restarting') setRestarting(false)
  }
  return (
    <div
      role="status"
      aria-label={text.label}
      className="flex min-w-0 flex-col gap-2 rounded-ticket border border-sidebar-border bg-sidebar-control-bg px-2.5 py-2 text-sidebar-fg"
    >
      <p className="flex min-w-0 items-start gap-2 text-[12.5px] leading-snug">
        <ArrowDownToLineIcon aria-hidden="true" className="mt-px size-3.5 shrink-0 text-sidebar-muted" strokeWidth={2.2} />
        <span className="min-w-0 break-words">{text.downloaded(status.version)}</span>
      </p>
      <Button size="xs" className="w-full" disabled={restarting} onClick={() => void restart()}>
        <RotateCwIcon />
        {restarting ? text.restarting : text.restart}
      </Button>
    </div>
  )
}
