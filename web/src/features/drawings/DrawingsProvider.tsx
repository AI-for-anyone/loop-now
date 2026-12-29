import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { deviceAuth } from '@/api/client'
import { checkDeviceSession } from '@/api/devices'
import { applyDrawingListEvent, createDrawing, deleteDrawing, drawingPath, forgetDrawing, keepDrawing, undeleteDrawing, useDrawings, type Drawing } from '@/api/drawings'
import { connectDrawingListEvents } from '@/api/events'
import { useContextInfo } from '@/api/queries'
import { t } from '@/i18n'
import { copyText } from '@/lib/clipboard'
import { describeError } from '@/lib/errors'
import { toastStore } from '@/lib/toast'
import { DrawingActionsContext, DrawingListContext, type DrawingActions } from './actions'
import { drawingNameOf, readScene } from './drawing-file'
import { DrawingLinksContext, drawingIdAt, type DrawingLinks } from './links'
import { RenameDrawingDialog } from './RenameDrawingDialog'

const text = t.drawings

// It draws the old versions, so it comes with the editor.
const VersionsDialog = lazy(() => import('./VersionsDialog').then((module) => ({ default: module.VersionsDialog })))

const failed = (what: string) => (error: unknown) => toastStore.show(`${what} ${describeError(error)}`)

// Keeps the list of drawings up to date and offers what can be done with them, to everything inside. onOpen and onRemoved: how the
// place around it shows a drawing, and what it does when the person deleted one; the answer says whether the drawing was shown.
export function DrawingsProvider({ onOpen, onRemoved, children }: { onOpen: (drawingId: string) => void; onRemoved?: (drawingId: string) => boolean; children: ReactNode }) {
  const client = useQueryClient()
  const [dialog, setDialog] = useState<{ kind: 'rename' | 'versions'; drawing: Drawing } | null>(null)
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

  const show = useCallback(
    (drawing: Drawing) => {
      keepDrawing(client, drawing)
      latest.current.onOpen(drawing.id)
    },
    [client],
  )

  const actions = useMemo<DrawingActions>(() => {
    const bringBack = ({ id, name }: Pick<Drawing, 'id' | 'name'>, reopen: boolean) =>
      undeleteDrawing(id).then((drawing) => {
        if (reopen) show(drawing)
        else keepDrawing(client, drawing)
        toastStore.show(text.back(name))
      }, failed(text.failed.undelete))
    return {
      open: (id) => latest.current.onOpen(id),
      create: (projectId) => void createDrawing(projectId, { name: text.untitled }).then(show, failed(text.failed.create)),
      duplicate: (drawing) => void createDrawing(drawing.projectId, { copyOf: drawing.id }).then(show, failed(text.failed.create)),
      importFile: (projectId, file) => {
        const { maxBytes } = latest.current
        if (maxBytes !== undefined && file.size > maxBytes) {
          toastStore.show(text.failed.tooLarge(file.name))
          return
        }
        void file.text().then((content) => {
          const scene = readScene(content)
          if (!scene) {
            toastStore.show(text.failed.notADrawing(file.name))
            return
          }
          return createDrawing(projectId, { name: drawingNameOf(file.name) ?? text.untitled, scene }).then(show, failed(text.failed.create))
        })
      },
      rename: (drawing) => setDialog({ kind: 'rename', drawing }),
      versions: (drawing) => setDialog({ kind: 'versions', drawing }),
      copyLink: (drawing) => void copyText(`${window.location.origin}${drawingPath(drawing.id)}`).then((copied) => toastStore.show(copied ? text.linkCopied : text.linkNotCopied)),
      remove: (drawing) =>
        void deleteDrawing(drawing.id).then(() => {
          const wasShown = latest.current.onRemoved?.(drawing.id) ?? false
          forgetDrawing(client, drawing.id)
          toastStore.show(text.deleted(drawing.name), undefined, { label: text.undo, run: () => void bringBack(drawing, wasShown) })
        }, failed(text.failed.delete)),
      bringBack: (drawing) => void bringBack(drawing, false),
    }
  }, [client, show])

  // The dialog follows the drawing: it may be renamed elsewhere, or go.
  const drawings = useDrawings()
  const listed = drawings?.find(({ id }) => id === dialog?.drawing.id)
  // Replies hang on this: it changes when a drawing comes, goes or moves, not whenever somebody draws.
  const files = drawings?.map(({ id, projectId, path }) => `${id}\n${projectId}\n${path}`).sort().join('\n\n')
  const links = useMemo<DrawingLinks>(
    () => ({ idAt: (rawURL) => drawingIdAt(drawings, rawURL), open: actions.open }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [files, actions],
  )
  const close = () => setDialog(null)
  return (
    <DrawingActionsContext value={actions}>
      <DrawingListContext value={drawings}>
        <DrawingLinksContext value={links}>{children}</DrawingLinksContext>
      </DrawingListContext>
      {dialog?.kind === 'rename' && <RenameDrawingDialog drawing={dialog.drawing} onClose={close} />}
      {dialog?.kind === 'versions' && (
        <Suspense fallback={null}>
          <VersionsDialog drawing={listed ?? dialog.drawing} onClose={close} />
        </Suspense>
      )}
    </DrawingActionsContext>
  )
}
