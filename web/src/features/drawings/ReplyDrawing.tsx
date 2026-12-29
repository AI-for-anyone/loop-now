import { useContext, type MouseEvent, type ReactNode } from 'react'
import { drawingPath } from '@/api/drawings'
import { isPlainClick } from '@/features/file-panel/open-file'
import { DrawingListContext } from './actions'
import { DrawingCard } from './DrawingCard'
import { DrawingLinksContext } from './links'

// How a reply opens a drawing: a click beside the conversation, with ⌘ or where there is no console around it, its own page in the browser.
function useOpenOnClick(drawingId: string) {
  const links = useContext(DrawingLinksContext)
  if (!links) return undefined
  return (event: MouseEvent) => {
    if (!isPlainClick(event)) return
    event.preventDefault()
    links.open(drawingId)
  }
}

interface Marked {
  'data-drawing-id'?: string
  'data-name'?: string
  title?: string
  children?: ReactNode
}

// What rehypeDrawings marks in a reply.
export function ReplyDrawingCard({ 'data-drawing-id': id = '', 'data-name': name = '' }: Marked) {
  const drawings = useContext(DrawingListContext)
  const onClick = useOpenOnClick(id)
  return <DrawingCard name={name} drawing={drawings && (drawings.find((drawing) => drawing.id === id) ?? null)} href={drawingPath(id)} onClick={onClick} />
}

export function ReplyDrawingLink({ 'data-drawing-id': id = '', title, children }: Marked) {
  const onClick = useOpenOnClick(id)
  return (
    <a href={drawingPath(id)} title={title} target="_blank" rel="noopener" onClick={onClick}>
      {children}
    </a>
  )
}
