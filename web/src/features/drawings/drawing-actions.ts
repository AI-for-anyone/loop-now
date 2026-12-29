import type { QueryClient } from '@tanstack/react-query'
import { createDrawing, createProgressDrawing, deleteDrawing, undeleteDrawing } from '@/api/drawing-changes'
import { drawingPath, forgetDrawing, keepDrawing, type Drawing } from '@/api/drawings'
import { t } from '@/i18n'
import { drawingText } from '@/i18n/drawing-parts'
import { copyText } from '@/lib/clipboard'
import { describeError } from '@/lib/errors'
import { toastStore } from '@/lib/toast'
import type { DrawingActions } from './actions'
import { drawingNameOf, readScene } from './drawing-file'

const text = drawingText

export interface OpenDialog {
  kind: 'rename' | 'versions'
  drawing: Drawing
}

// Asked anew each time, since undo comes later. How the place around shows a drawing, and what it does when the person deleted one (the answer says whether it was shown).
export interface DrawingPlace {
  onOpen: (drawingId: string) => void
  onRemoved?: (drawingId: string) => boolean
  maxBytes?: number
}

const failed = (what: string) => (error: unknown) => toastStore.show(`${what} ${describeError(error)}`)

// The message that offers to undo a deletion, by drawing: it goes once the drawing is back, however that was done.
const undoOffers = new Map<string, number>()

export function drawingActions(client: QueryClient, place: () => DrawingPlace, openDialog: (dialog: OpenDialog) => void): DrawingActions {
  const show = (drawing: Drawing) => {
    keepDrawing(client, drawing)
    place().onOpen(drawing.id)
  }
  const bringBack = (id: string, then: (drawing: Drawing) => void) =>
    void undeleteDrawing(id).then((drawing) => {
      const offer = undoOffers.get(id)
      if (offer !== undefined) toastStore.dismiss(offer)
      undoOffers.delete(id)
      then(drawing)
    }, failed(text.failed.undelete))
  return {
    open: (id) => place().onOpen(id),
    create: (projectId) => void createDrawing(projectId, { name: t.drawings.untitled }).then(show, failed(text.failed.create)),
    createProgress: (projectId) => void createProgressDrawing(projectId).then(show, failed(text.failed.create)),
    duplicate: (drawing) => void createDrawing(drawing.projectId, { copyOf: drawing.id }).then(show, failed(text.failed.create)),
    importFile: (projectId, file) => {
      const { maxBytes } = place()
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
        return createDrawing(projectId, { name: drawingNameOf(file.name) ?? t.drawings.untitled, scene }).then(show, failed(text.failed.create))
      })
    },
    rename: (drawing) => openDialog({ kind: 'rename', drawing }),
    versions: (drawing) => openDialog({ kind: 'versions', drawing }),
    copyLink: (drawing) => void copyText(`${window.location.origin}${drawingPath(drawing.id)}`).then((copied) => toastStore.show(copied ? text.linkCopied : text.linkNotCopied)),
    remove: (drawing) =>
      void deleteDrawing(drawing.id).then(() => {
        const wasShown = place().onRemoved?.(drawing.id) ?? false
        forgetDrawing(client, drawing.id)
        const undo = () =>
          bringBack(drawing.id, (back) => {
            if (wasShown) show(back)
            else keepDrawing(client, back)
            toastStore.show(text.back(drawing.name))
          })
        undoOffers.set(drawing.id, toastStore.show(text.deleted(drawing.name), undefined, { label: text.undo, run: undo }))
      }, failed(text.failed.delete)),
    // Asked for where the drawing was: there it is to be seen again, and needs no message.
    bringBack: ({ id }) => bringBack(id, (drawing) => keepDrawing(client, drawing)),
  }
}
