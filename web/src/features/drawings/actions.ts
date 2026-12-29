import { createContext, useContext } from 'react'
import type { Drawing } from '@/api/drawings'

// What can be done with drawings, wherever they are shown: rows on the left, the panel, a page of their own.
export interface DrawingActions {
  open: (drawingId: string) => void
  create: (projectId: string) => void
  // The progress drawing of a project that has none.
  createProgress: (projectId: string) => void
  // Makes a drawing of a dropped .excalidraw file.
  importFile: (projectId: string, file: File) => void
  duplicate: (drawing: Drawing) => void
  rename: (drawing: Drawing) => void
  versions: (drawing: Drawing) => void
  copyLink: (drawing: Drawing) => void
  remove: (drawing: Drawing) => void
  bringBack: (drawing: Pick<Drawing, 'id'>) => void
}

// The drawings of all projects; undefined until they are there.
export const DrawingListContext = createContext<readonly Drawing[] | undefined>(undefined)

export const DrawingActionsContext = createContext<DrawingActions | null>(null)

export function useDrawingActions(): DrawingActions {
  const actions = useContext(DrawingActionsContext)
  if (!actions) throw new Error('DrawingsProvider is missing')
  return actions
}
