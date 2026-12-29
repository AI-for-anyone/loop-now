import { useEffect, useSyncExternalStore } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { deviceAuth } from '@/api/client'
import { drawingPath, useDrawing } from '@/api/drawings'
import { useProjects } from '@/api/queries'
import { Toasts } from '@/components/Toasts'
import { Button } from '@/components/ui/button'
import { PairPage } from '@/features/devices/PairPage'
import { drawingText } from '@/i18n/drawing-parts'
import { usePhoneShell } from '@/lib/use-media-query'
import { projectBase } from '@/lib/scope'
import { DrawingMenu } from './DrawingMenu'
import { DrawingsProvider } from './DrawingsProvider'
import { DrawingSaveNote, DrawingView } from './DrawingView'

const text = drawingText

// /drawings/<id>: one drawing with the whole browser tab for itself. A device without a session pairs first and is then here again.
export function DrawingPage() {
  const { drawingId = '' } = useParams()
  const navigate = useNavigate()
  const unauthenticated = useSyncExternalStore(deviceAuth.subscribe, deviceAuth.isUnauthenticated)
  if (unauthenticated) return <PairPage mode="gate" />
  return (
    <DrawingsProvider onOpen={(id) => void navigate(drawingPath(id))}>
      <OwnPage key={drawingId} drawingId={drawingId} />
      <Toasts />
    </DrawingsProvider>
  )
}

function OwnPage({ drawingId }: { drawingId: string }) {
  const drawing = useDrawing(drawingId)
  const project = useProjects().data?.projects.find(({ id }) => id === drawing?.projectId)
  const phone = usePhoneShell()
  const title = drawing && project && text.page.title(drawing.name, project.name)
  useEffect(() => {
    if (!title) return
    const before = document.title
    document.title = title
    return () => {
      document.title = before
    }
  }, [title])
  const home = project ? projectBase(project.name) : '/'
  const homeLabel = project ? text.page.toProject(project.name) : text.state.toConsole
  return (
    <div className="flex h-dvh min-h-0 flex-col bg-surface-canvas text-ink">
      <header className="flex h-11 shrink-0 items-center gap-2.5 border-b border-hairline pr-2.5 pl-3">
        <Link to={home} aria-label={homeLabel} title={homeLabel} className="shrink-0 rounded-[6px] outline-none focus-visible:shadow-focus">
          <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className="size-[22px]" />
        </Link>
        {drawing && (
          <h1 className="flex min-w-0 items-baseline gap-2 text-[13px] leading-5">
            <span className="min-w-0 truncate font-medium" title={drawing.name}>
              {drawing.name}
            </span>
            {project && <span className="min-w-0 truncate font-normal text-ink-500">{project.name}</span>}
          </h1>
        )}
        <span className="ml-auto flex min-w-0 items-center gap-2">
          <DrawingSaveNote drawingId={drawingId} />
          {drawing && !phone && (
            <DrawingMenu
              drawing={drawing}
              label={text.moreActions}
              onPage
              className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-ink-500 transition-colors outline-none hover:bg-surface-hover hover:text-ink focus-visible:shadow-focus"
              iconClassName="size-4"
            />
          )}
        </span>
      </header>
      <main className="min-h-0 flex-1">
        <DrawingView
          drawingId={drawingId}
          back={
            <Button asChild size="sm">
              <Link to={home}>{text.state.toConsole}</Link>
            </Button>
          }
        />
      </main>
    </div>
  )
}
