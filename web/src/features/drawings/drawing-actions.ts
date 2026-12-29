import type { QueryClient } from '@tanstack/react-query'
import { createDrawing, deleteDrawing, undeleteDrawing } from '@/api/drawing-changes'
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

export function drawingActions(client: QueryClient, place: () => DrawingPlace, openDialog: (dialog: OpenDialog) => void): DrawingActions {
  const show = (drawing: Drawing) => {
    keepDrawing(client, drawing)
    place().onOpen(drawing.id)
  }
  const bringBack = ({ id, name }: Pick<Drawing, 'id' | 'name'>, reopen: boolean) =>
    undeleteDrawing(id).then((drawing) => {
      if (reopen) show(drawing)
      else keepDrawing(client, drawing)
      toastStore.show(text.back(name))
    }, failed(text.failed.undelete))
  return {
    open: (id) => place().onOpen(id),
    create: (projectId) => void createDrawing(projectId, { name: t.drawings.untitled }).then(show, failed(text.failed.create)),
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
        toastStore.show(text.deleted(drawing.name), undefined, { label: text.undo, run: () => void bringBack(drawing, wasShown) })
      }, failed(text.failed.delete)),
    bringBack: (drawing) => void bringBack(drawing, false),
  }
}
