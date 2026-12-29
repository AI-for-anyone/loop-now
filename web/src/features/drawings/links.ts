import { createContext, useContext, type MouseEvent } from 'react'
import { drawingPath, type Drawing } from '@/api/drawings'
import { isPlainClick } from '@/features/file-panel/open-file'

const PROJECT_FILE = /\/projects\/([^/]+)\/context-folder\/raw\/(.+)$/

// The drawing whose file is at an address of the project folder's raw view; null when it is no drawing of a project.
export function drawingIdAt(drawings: readonly Drawing[] | undefined, rawURL: string): string | null {
  const [, projectId, file] = PROJECT_FILE.exec(rawURL) ?? []
  if (!projectId || !file) return null
  const path = file.split('/').map(decodeURIComponent).join('/')
  return drawings?.find((drawing) => drawing.projectId === projectId && drawing.path === path)?.id ?? null
}

export interface DrawingLinks {
  idAt: (rawURL: string) => string | null
  open: (drawingId: string) => void
}

export const DrawingLinksContext = createContext<DrawingLinks | null>(null)

// How a link to a file goes when the file is one of the project's drawings: a click opens the drawing, a browser tab gets its own page.
export function useDrawingLink(rawURL: string | undefined): { href: string; onClick: (event: MouseEvent) => void } | null {
  const links = useContext(DrawingLinksContext)
  const id = rawURL === undefined ? null : (links?.idAt(rawURL) ?? null)
  if (!links || id === null) return null
  return {
    href: drawingPath(id),
    onClick: (event) => {
      if (!isPlainClick(event)) return
      event.preventDefault()
      links.open(id)
    },
  }
}
