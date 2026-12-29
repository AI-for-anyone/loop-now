import { useEffect } from 'react'
import { useDrawing } from '@/api/drawings'
import { t } from '@/i18n'
import { toastStore } from '@/lib/toast'
import type { OpenDialog } from './drawing-actions'
import { later } from './later'
import { RenameDrawingDialog } from './RenameDrawingDialog'

export function DrawingDialog({ kind, drawing, onClose }: OpenDialog & { onClose: () => void }) {
  if (kind === 'rename') return <RenameDrawingDialog drawing={drawing} onClose={onClose} />
  return <Versions drawing={drawing} onClose={onClose} />
}

// It draws the old versions, so it comes with the editor.
const useVersionsDialog = later(() => import('./VersionsDialog'))

function Versions({ drawing, onClose }: Pick<OpenDialog, 'drawing'> & { onClose: () => void }) {
  // The dialog follows the drawing: it may be renamed elsewhere, or go.
  const listed = useDrawing(drawing.id)
  const dialog = useVersionsDialog()
  const failed = dialog === 'failed'
  useEffect(() => {
    if (!failed) return
    toastStore.show(t.drawings.toolsFailed)
    onClose()
  }, [failed, onClose])
  if (!dialog || dialog === 'failed') return null
  return <dialog.VersionsDialog drawing={listed ?? drawing} onClose={onClose} />
}
