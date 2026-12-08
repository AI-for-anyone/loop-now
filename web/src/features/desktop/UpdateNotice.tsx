import { useState } from 'react'
import { ArrowDownToLineIcon, DownloadIcon, RotateCwIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import type { DesktopUpdateInstallResult } from './desktop'
import { useDesktopUpdates } from './update-status'

// In the sidebar's bottom dock of the desktop app, for a new version this build can install: offered with "Download and update" (with a
// line when a download did not finish), then downloading with how far it has got, then downloaded with "Restart and update". Nothing
// downloads before the click unless the person turned the switch for automatic updates on. The shell asks first when Agents or task
// steps are working; the app never restarts by itself, and otherwise the version installs when the app next quits. A build that only
// points to the download page shows nothing here (Global settings › App updates links to it).
export function UpdateNotice() {
  const updates = useDesktopUpdates()
  const [downloading, setDownloading] = useState(false)
  const [restarting, setRestarting] = useState(false)
  if (!updates) return null
  const view = updates.view
  if (view.state !== 'downloadable' && view.state !== 'downloading' && view.state !== 'downloaded') return null
  const text = t.shell.update
  const download = async () => {
    setDownloading(true)
    try {
      await updates.download()
    } catch {
      // The shell's next status says how it went.
    } finally {
      setDownloading(false)
    }
  }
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
        <span className="min-w-0 break-words">
          {view.state === 'downloadable'
            ? text.available(view.version)
            : view.state === 'downloading'
              ? text.downloading(view.version)
              : text.downloaded(view.version)}
          {/* The percent changes about once a second; screen readers are told about the download, not every step of it. */}
          {view.state === 'downloading' && view.percent !== undefined && <span aria-live="off"> {text.percent(view.percent)}</span>}
        </span>
      </p>
      {view.state === 'downloadable' && view.failed && <p className="text-[12px] leading-snug text-sidebar-muted">{text.downloadFailed}</p>}
      {view.state === 'downloadable' && (
        <Button size="xs" className="w-full" disabled={downloading} onClick={() => void download()}>
          <DownloadIcon />
          {text.download}
        </Button>
      )}
      {view.state === 'downloaded' && (
        <Button size="xs" className="w-full" disabled={restarting} onClick={() => void restart()}>
          <RotateCwIcon />
          {restarting ? text.restarting : text.restart}
        </Button>
      )}
    </div>
  )
}
