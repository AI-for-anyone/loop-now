import { useState } from 'react'
import { useDrawingVersion, useDrawingVersions, useRestoreDrawingVersion, type Drawing } from '@/api/drawings'
import type { Schemas } from '@/api/client'
import { ErrorAlert } from '@/components/ErrorAlert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { t } from '@/i18n'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import { DrawingNote, Loading } from './DrawingView'
import SceneView from './editor/SceneView'

const text = t.drawings.versions

const madeBy = ({ kind, agentName }: Schemas['DrawingActor']) => (kind === 'agent' ? text.by.agent(agentName) : text.by[kind])

// The old versions of a drawing, newest first, each to look at beside the list and to go back to.
export function VersionsDialog({ drawing, onClose }: { drawing: Drawing; onClose: () => void }) {
  const versions = useDrawingVersions(drawing.id)
  const [picked, setPicked] = useState<string | null>(null)
  const list = versions.data ?? []
  const shown = list.find(({ id }) => id === picked) ?? list[0] ?? null
  const version = useDrawingVersion(drawing.id, shown?.id ?? null)
  const restore = useRestoreDrawingVersion(drawing.id)
  const now = useNow(30_000)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[920px]" onKeyDown={(event) => event.stopPropagation()}>
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">{text.title(drawing.name)}</DialogTitle>
        </DialogHeader>
        {versions.isPending ? (
          <Loading />
        ) : versions.error ? (
          <ErrorAlert error={versions.error} />
        ) : !shown ? (
          <p className="py-6 text-[13.5px] text-ink-500">{text.empty}</p>
        ) : (
          <>
            <div className="grid h-[min(520px,58dvh)] gap-3 max-sm:grid-rows-[minmax(0,1fr)_132px] sm:grid-cols-[212px_minmax(0,1fr)]">
              <ul aria-label={text.list} className="riso-scrollbar -mx-1 flex min-h-0 flex-col gap-0.5 overflow-y-auto px-1 max-sm:order-2">
                {list.map((one) => {
                  const current = one.id === shown.id
                  return (
                    <li key={one.id}>
                      <button
                        type="button"
                        aria-pressed={current}
                        onClick={() => setPicked(one.id)}
                        className={cn('grid w-full cursor-pointer gap-0.5 rounded-ticket px-2.5 py-2 text-left outline-none focus-visible:shadow-focus', current ? 'bg-surface-active' : 'hover:bg-surface-hover')}
                      >
                        <span className="text-[13px] leading-5 font-medium text-ink tabular-nums">{t.leftSide.when(one.updatedAt, now)}</span>
                        <span className="truncate text-[12px] leading-4 text-ink-500">
                          {madeBy(one.updatedBy)} · {text.elements(one.elementCount)}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
              <div data-version-preview className="min-h-0 min-w-0 overflow-hidden rounded-card border border-hairline">
                {version.data ? <SceneView key={shown.id} scene={version.data} name={drawing.name} /> : version.error ? <DrawingNote title={text.failed} /> : <Loading />}
              </div>
            </div>
            <ErrorAlert error={restore.error} />
            <DialogFooter className="items-center sm:justify-between">
              <p className="text-[12.5px] text-ink-500">{text.note}</p>
              <Button type="button" disabled={restore.isPending} onClick={() => restore.mutate(shown.id, { onSuccess: onClose })}>
                {restore.isPending ? text.restoring : text.restore}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
