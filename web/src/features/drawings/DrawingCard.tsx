import { useState, type MouseEvent, type ReactNode } from 'react'
import { FrameIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { config } from '@/config'
import { t } from '@/i18n'
import { useTheme } from '@/theme/store'

type Drawing = Schemas['Drawing']

const text = t.agentDrawings.card

// The drawing as a picture. The server makes it from what the drawing holds now; the time of its last change is there so that an <img> asks
// again.
export const drawingPictureURL = (drawing: Pick<Drawing, 'id' | 'updatedAt'>, theme: 'light' | 'dark') =>
  `${config.apiBase}/drawings/${encodeURIComponent(drawing.id)}/picture.svg?${new URLSearchParams({ theme, at: drawing.updatedAt }).toString()}`

export interface DrawingCardProps {
  // What the reply calls it, for when it is not there any more.
  name: string
  // null: there is none with this id. undefined: the list of drawings has not come yet.
  drawing: Drawing | null | undefined
  href: string
  onClick?: (event: MouseEvent) => void
}

function SmallCard({ state, name, note }: { state: 'gone' | 'unreadable'; name: string; note: string }) {
  return (
    <>
      <span className="md-file-card-icon md-drawing-icon" aria-hidden="true">
        <FrameIcon strokeWidth={1.75} />
      </span>
      <span className="md-file-card-meta">
        <span className="md-file-card-name">{name}</span>
        <span className="md-file-card-sub" data-md-drawing-note={state}>
          {note}
        </span>
      </span>
    </>
  )
}

// A drawing in a reply: how it looks now, and its name. A click opens it beside the conversation. Spans only, so that it can stand in the
// paragraph that names it.
export function DrawingCard({ name: written, drawing, href, onClick }: DrawingCardProps) {
  const { resolvedTheme } = useTheme()
  const [failed, setFailed] = useState<string | null>(null)
  const name = drawing?.name ?? (written.trim() || text.unnamed)
  if (drawing === null)
    return (
      <span className="md-file-card" data-md-drawing="gone" data-md-file-card-state="missing" title={name}>
        <SmallCard state="gone" name={name} note={text.gone} />
      </span>
    )

  const link = { href, onClick, target: '_blank', rel: 'noopener', 'aria-label': text.open(name), title: name } as const
  if (drawing && !drawing.readable)
    return (
      <span className="md-file-card" data-md-drawing="unreadable">
        <a {...link} className="md-file-card-main">
          <SmallCard state="unreadable" name={name} note={text.unreadable} />
        </a>
      </span>
    )

  const src = drawing && drawingPictureURL(drawing, resolvedTheme)
  let inside: ReactNode = null
  if (drawing?.elementCount === 0) inside = <span className="md-drawing-note">{text.empty}</span>
  else if (src && failed === src) inside = <span className="md-drawing-note">{text.failed}</span>
  // The same element for every change: the browser shows the last picture until the next one is there.
  else if (src) inside = <img src={src} alt="" loading="lazy" onError={() => setFailed(src)} />
  return (
    <a {...link} className="md-drawing-card" data-md-drawing={drawing ? 'ready' : 'loading'}>
      <span className="md-drawing-picture">{inside}</span>
      <span className="md-drawing-name">{name}</span>
    </a>
  )
}
