import { useEffect, useRef } from 'react'
import { useBlocker, type Location } from 'react-router'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { skipsUnsavedPrompt } from '@/features/agent-config/unsaved-guard'
import { t } from '@/i18n'

// Asks before the window goes where changes that are not saved would be lost. The router knows one such question at a time, so there is one
// of these on a page.
export function LeaveGuard({ loses }: { loses: (from: Location, to: Location) => boolean }) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => !skipsUnsavedPrompt(nextLocation.state) && loses(currentLocation, nextLocation))
  const leaving = useRef(false)
  useEffect(() => {
    if (blocker.state === 'blocked') leaving.current = false
  }, [blocker.state])
  return (
    <ConfirmDialog
      open={blocker.state === 'blocked'}
      onOpenChange={(open) => {
        if (!open && !leaving.current && blocker.state === 'blocked') blocker.reset()
      }}
      title={t.common.unsavedTitle}
      body={t.common.unsavedLeave}
      confirmLabel={t.common.leave}
      onConfirm={() => {
        if (blocker.state !== 'blocked') return
        leaving.current = true
        blocker.proceed()
      }}
    />
  )
}
