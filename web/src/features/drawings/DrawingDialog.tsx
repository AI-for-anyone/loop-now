import { lazy, Suspense } from 'react'
import { useDrawing } from '@/api/drawings'
import type { OpenDialog } from './drawing-actions'
import { RenameDrawingDialog } from './RenameDrawingDialog'

// It draws the old versions, so it comes with the editor.
const VersionsDialog = lazy(() => import('./VersionsDialog').then((module) => ({ default: module.VersionsDialog })))

export function DrawingDialog({ kind, drawing, onClose }: OpenDialog & { onClose: () => void }) {
  // The dialog follows the drawing: it may be renamed elsewhere, or go.
  const listed = useDrawing(drawing.id)
  if (kind === 'rename') return <RenameDrawingDialog drawing={drawing} onClose={onClose} />
  return (
    <Suspense fallback={null}>
      <VersionsDialog drawing={listed ?? drawing} onClose={onClose} />
    </Suspense>
  )
}
