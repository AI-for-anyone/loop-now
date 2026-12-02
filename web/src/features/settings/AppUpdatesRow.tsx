import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import type { DesktopUpdateInstallResult } from '@/features/desktop/desktop'
import type { DesktopUpdates } from '@/features/desktop/update-status'
import { t } from '@/i18n'

const releasePage = (version: string) => `https://github.com/AI-for-anyone/loop-now/releases/tag/v${version}`

// Global settings › App updates in the desktop app: the switch "Download and install updates automatically" (saved by the shell, which
// owns it together with the menu bar's checkbox), then what the shell knows about a new version and the action that fits: download it
// (switch off), restart to install it, or the download page (a build that cannot install updates).
export function AppUpdatesRow({ updates }: { updates: DesktopUpdates }) {
  const id = useId()
  const c = t.settings.updates
  const { view } = updates
  const [busy, setBusy] = useState(false)
  const [restarting, setRestarting] = useState(false)

  const toggle = async (on: boolean) => {
    setBusy(true)
    try {
      await updates.setAutomatic(on)
    } finally {
      setBusy(false)
    }
  }
  const restart = async () => {
    setRestarting(true)
    const result = await updates.install().catch((): DesktopUpdateInstallResult => 'unavailable')
    if (result !== 'restarting') setRestarting(false)
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-4 border-b border-hairline px-1 pb-3">
        <div className="grid min-w-0 flex-1 gap-0.5 leading-[1.5]">
          <label htmlFor={id} className="cursor-pointer text-[14.5px] font-semibold">
            {c.automatic}
          </label>
          <p id={`${id}-description`} className="text-[13.5px] text-ink-700">
            {view.canInstall ? c.automaticHint : c.cannotInstall}
          </p>
        </div>
        <Switch
          id={id}
          checked={view.automatic}
          disabled={!view.canInstall || busy}
          aria-describedby={`${id}-description`}
          onCheckedChange={(on) => void toggle(on)}
        />
      </div>
      {view.state !== 'none' && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1">
          <p className="min-w-0 flex-[1_1_280px] text-[14px] text-ink-700">
            {view.state === 'downloading'
              ? c.downloading(view.version)
              : view.state === 'downloaded'
                ? c.downloaded(view.version)
                : c.available(view.version)}
          </p>
          {view.state === 'downloadable' && (
            <Button variant="secondary" onClick={() => void updates.download()}>
              {c.download}
            </Button>
          )}
          {view.state === 'downloaded' && (
            <Button disabled={restarting} onClick={() => void restart()}>
              {restarting ? c.restarting : c.restart}
            </Button>
          )}
          {view.state === 'available' && (
            <Button asChild variant="secondary">
              <a href={releasePage(view.version)} target="_blank" rel="noreferrer">
                {c.downloadPage}
              </a>
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
