import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { deviceAuth, type Schemas } from '@/api/client'
import { useDrawings, type Drawing } from '@/api/drawings'
import { useProjects } from '@/api/queries'
import { Toasts } from '@/components/Toasts'
import { Button } from '@/components/ui/button'
import { PairPage } from '@/features/devices/PairPage'
import { drawingText as text } from '@/i18n/drawing-parts'
import { useDrawingActions } from './actions'
import { KeptDrawings } from './DrawingHosts'
import { DrawingOverview } from './DrawingOverview'
import { DrawingTabBar } from './DrawingTabBar'
import { Loading } from './DrawingView'
import { isDrawingFile } from './is-drawing-file'
import { flushDrawing } from './sessions'
import { DrawingsProvider } from './DrawingsProvider'
import { useDrawingTabs, type DrawingTabs } from './use-drawing-tabs'
import './workspace.css'

export function DrawingPage() {
  const unauthenticated = useSyncExternalStore(deviceAuth.subscribe, deviceAuth.isUnauthenticated)
  return unauthenticated ? <PairPage mode="gate" /> : <BrowserDrawings />
}

type Project = Schemas['Project']

function BrowserDrawings() {
  const { drawingId } = useParams()
  const [params] = useSearchParams()
  const projects = useProjects().data?.projects
  const drawings = useDrawings()
  const active = drawings?.find(({ id }) => id === drawingId)
  const selected = projects?.find(({ id }) => id === (drawingId ? active?.projectId : params.get('project')))
  const tabs = useDrawingTabs(drawingId, drawings, selected?.id ?? active?.projectId)
  const current = drawingId ? selected : selected ?? projects?.find(({ id }) => id === tabs.lastProjectId) ?? projects?.[0]

  const title = active && selected ? text.page.title(active.name, selected.name) : text.heading
  useEffect(() => {
    const before = document.title
    document.title = title
    return () => {
      document.title = before
    }
  }, [title])

  return (
    <DrawingsProvider onOpen={tabs.open}>
      <Workspace tabs={tabs} drawings={drawings} projects={projects} selected={selected} current={current} />
      <Toasts />
    </DrawingsProvider>
  )
}

interface WorkspaceProps {
  tabs: DrawingTabs
  drawings?: Drawing[]
  projects?: Project[]
  selected?: Project
  current?: Project
}

function Workspace({ tabs, drawings, projects, selected, current }: WorkspaceProps) {
  const actions = useDrawingActions()
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
  const { activeId } = tabs
  const target = drawings && current
  const create = target && (() => actions.create(target.id))
  const importFiles = (files: File[]) => {
    if (target) for (const file of files) actions.importFile(target.id, file)
  }

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const { target, code, key, altKey, metaKey, ctrlKey, shiftKey } = event
    if (event.isComposing || (shiftKey && !(altKey && activeId && (key === 'ArrowLeft' || key === 'ArrowRight')))) return
    const run = (action: () => void) => {
      event.preventDefault()
      event.stopPropagation()
      action()
    }
    if (!altKey && (metaKey || ctrlKey) && key.toLowerCase() === 's') return run(() => activeId && flushDrawing(activeId))
    if (ctrlKey || metaKey || (!altKey && (activeId || key !== 'Escape'))) return
    if (target instanceof Element && target.closest('[role="dialog"], [role="menu"], .excalidraw-modal-container')) return
    const search = !activeId && target instanceof HTMLInputElement && target.type === 'search'
    if (!search && target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return
    if (shiftKey && activeId) {
      const from = tabs.ids.indexOf(activeId)
      return run(() => tabs.move(from, from + (key === 'ArrowLeft' ? -1 : 1)))
    }
    if (!altKey) {
      // The drag registers its Escape listener after this page's capture listener.
      if (!search && !document.querySelector('.drawing-bar [data-reordering]')) run(tabs.toggle)
      return
    }
    const number = /^Digit([1-9])$/.exec(code)?.[1]
    const id = number && tabs.ids[Number(number) - 1]
    if (id) run(() => tabs.open(id))
    else if (code === 'KeyP') run(tabs.toggle)
    else if (code === 'KeyW' && activeId) run(() => tabs.close(activeId))
    else if (code === 'KeyN' && create) run(create)
  })
  useEffect(() => {
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  return (
    <div
      className="flex h-dvh min-h-0 flex-col bg-surface-canvas text-ink"
      onDragOverCapture={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault()
      }}
      onDropCapture={(event) => {
        const files = Array.from(event.dataTransfer.files).filter((file) => isDrawingFile(file.name))
        if (!files.length) return
        event.preventDefault()
        event.stopPropagation()
        importFiles(files)
      }}
    >
      <DrawingTabBar tabs={tabs} drawings={drawings} projects={projects} project={selected} target={target} create={create} />
      <main className="min-h-0 flex-1">
        <div ref={setSlot} hidden={!activeId} tabIndex={-1} data-drawing-slot="" className="h-full outline-none" />
        <KeptDrawings
          open={new Set(tabs.ids)}
          slot={activeId && slot ? { drawingId: activeId, element: slot } : null}
          back={<Button asChild size="sm"><Link to="/">{text.state.toConsole}</Link></Button>}
        />
        {!activeId && (projects && drawings ? (
          <DrawingOverview drawings={drawings} projects={projects} selected={selected} target={target} importFiles={importFiles} onBack={tabs.toggle} />
        ) : <Loading />)}
      </main>
    </div>
  )
}
