import { createContext, useContext, type MouseEvent } from 'react'
import { drawingPath, type Drawing } from '@/api/drawings'
import { isPlainClick } from '@/features/file-panel/open-file'

const PROJECT_FILE = /\/projects\/([^/]+)\/context-folder\/raw\/(.+)$/
const OWN_PAGE = /^\/drawings\/([^/?#]+)/

// The drawing an address stands for: that of its own page, or of its file in the raw view of the project folder; null when it is no
// drawing of a project.
export function drawingIdAt(drawings: readonly Drawing[] | undefined, address: string): string | null {
  const own = OWN_PAGE.exec(address)?.[1]
  if (own) return drawings?.find(({ id }) => id === own)?.id ?? null
  const [, projectId, file] = PROJECT_FILE.exec(address) ?? []
  if (!projectId || !file) return null
  const path = file.split('/').map(decodeURIComponent).join('/')
  return drawings?.find((drawing) => drawing.projectId === projectId && drawing.path === path)?.id ?? null
}

export interface DrawingLinks {
  idAt: (address: string) => string | null
  open: (drawingId: string) => void
}

export const DrawingLinksContext = createContext<DrawingLinks | null>(null)

// How a link goes that leads to one of the drawings, by its page or by its file: a click opens the drawing, a browser tab gets its own page.
export function useDrawingLink(address: string | undefined): { href: string; onClick: (event: MouseEvent) => void } | null {
  const links = useContext(DrawingLinksContext)
  const id = address === undefined ? null : (links?.idAt(address) ?? null)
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
