import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { deviceAuth } from '@/api/client'
import { checkDeviceSession } from '@/api/devices'
import { applyDrawingListEvent, useDrawings } from '@/api/drawings'
import { connectDrawingListEvents } from '@/api/events'
import { useContextInfo } from '@/api/queries'
import { t } from '@/i18n'
import { toastStore } from '@/lib/toast'
import { DrawingActionsContext, DrawingListContext, type DrawingActions } from './actions'
import type { OpenDialog } from './drawing-actions'
import { DrawingDialog } from './lazy'
import { DrawingLinksContext, drawingIdAt, type DrawingLinks } from './links'
import { loadParts } from './load-parts'
import { seenDrawings } from './seen-drawings'

// Keeps the list of drawings up to date and offers what can be done with them, to everything inside. onOpen and onRemoved: how the
// place around it shows a drawing, and what it does when the person deleted one; the answer says whether the drawing was shown.
export function DrawingsProvider({ onOpen, onRemoved, children }: { onOpen: (drawingId: string) => void; onRemoved?: (drawingId: string) => boolean; children: ReactNode }) {
  const client = useQueryClient()
  const [dialog, setDialog] = useState<OpenDialog | null>(null)
  const maxBytes = useContextInfo().data?.limits.drawing.maxBytes
  const latest = useRef({ onOpen, onRemoved, maxBytes })
  useEffect(() => {
    latest.current = { onOpen, onRemoved, maxBytes }
  })

  useEffect(
    () =>
      connectDrawingListEvents({
        onEvent: (event) => applyDrawingListEvent(client, event),
        onState: () => {},
        onClosed: async () => (deviceAuth.door() !== 'local' ? checkDeviceSession() : true),
      }),
    [client],
  )

  const actions = useMemo<DrawingActions>(() => {
    // What makes, changes or removes a drawing comes with the first use.
    const run = (use: (all: DrawingActions) => void) =>
      void loadParts().then(
        (parts) => use(parts.drawingActions(client, () => latest.current, setDialog)),
        () => toastStore.show(t.drawings.toolsFailed),
      )
    return {
      open: (id) => latest.current.onOpen(id),
      create: (projectId) => run((all) => all.create(projectId)),
      createProgress: (projectId) => run((all) => all.createProgress(projectId)),
      duplicate: (drawing) => run((all) => all.duplicate(drawing)),
      importFile: (projectId, file) => run((all) => all.importFile(projectId, file)),
      rename: (drawing) => run((all) => all.rename(drawing)),
      versions: (drawing) => run((all) => all.versions(drawing)),
      copyLink: (drawing) => run((all) => all.copyLink(drawing)),
      remove: (drawing) => run((all) => all.remove(drawing)),
      bringBack: (drawing) => run((all) => all.bringBack(drawing)),
    }
  }, [client])

  const drawings = useDrawings()
  useEffect(() => {
    if (drawings) seenDrawings.begin(drawings)
  }, [drawings])
  // Replies hang on this: it changes when a drawing comes, goes or moves, not whenever somebody draws.
  const files = drawings?.map(({ id, projectId, path }) => `${id}\n${projectId}\n${path}`).sort().join('\n\n')
  const links = useMemo<DrawingLinks>(
    () => ({ idAt: (address) => drawingIdAt(drawings, address), open: actions.open }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [files, actions],
  )
  return (
    <DrawingActionsContext value={actions}>
      <DrawingListContext value={drawings}>
        <DrawingLinksContext value={links}>{children}</DrawingLinksContext>
      </DrawingListContext>
      {dialog && <DrawingDialog {...dialog} onClose={() => setDialog(null)} />}
    </DrawingActionsContext>
  )
}
