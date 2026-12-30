import './assets'
import '@excalidraw/excalidraw/index.css'
import './drawings.css'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Excalidraw, MainMenu, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types'
import type { Schemas } from '@/api/client'
import { useContextInfo } from '@/api/queries'
import { drawingText } from '@/i18n/drawing-parts'
import { locale } from '@/i18n/locale'
import { useTheme } from '@/theme/store'
import { focusDrawing, keepFocus } from '../focus'
import { readPens, readView, viewOf, writePens, writeView } from '../remembered-view'
import type { DrawingElement, DrawingSession } from '../session'
import { taskAt, taskOfChosen } from '../task-cards'
import { inOrder } from './as-given'
import { isFileKey, onTap, sortDrop } from './own-events'
import { editorPort } from './port'
import { allInView, middleInView } from './views'

export interface DrawingEditorProps {
  session: DrawingSession
  content: Schemas['DrawingContent']
  name: string
  // To look at: no tools, nothing can be changed.
  viewOnly: boolean
  shown: boolean
  // An .excalidraw file was dropped on the drawing.
  onImport: (file: File) => void
  // The task whose card is chosen; null when none is.
  onTask: (taskId: string | null) => void
}

type AppState = ReturnType<ExcalidrawImperativeAPI['getAppState']>

const VIEW_SAVE_MS = 400

// Color, width, font and so on, chosen for what is drawn next: the same in every drawing.
const pensOf = (state: AppState) => Object.fromEntries(Object.entries(state).filter(([name]) => name.startsWith('currentItem')))

const startOf = (content: Schemas['DrawingContent'], viewOnly: boolean) => {
  const seen = readView(content.drawing.id)
  const elements = inOrder([...content.elements, ...content.deletedElements])
  return {
    elements,
    data: {
      elements,
      appState: {
        ...readPens(),
        ...content.appState,
        // A narrow editor would begin with the lasso, made for fingers; the panel is narrow on a computer too.
        preferredSelectionTool: { type: 'selection', initialized: true },
        ...(seen && { zoom: { value: seen.zoom } }),
      },
    } as unknown as ExcalidrawInitialDataState,
    // What the person saw last; the first time all of it, beside the tools that come when something in it is chosen.
    state: seen ? middleInView(seen) : allInView(content.elements, { ui: viewOnly ? true : { reserve: { stylesPanel: true } } }),
  }
}

// The editor of one drawing. The session feeds it and saves what is drawn; this knows how Excalidraw is set up in Loop Now: nothing of
// other sites, no files on disk, no AI, no libraries.
export default function DrawingEditor({ session, content, name, viewOnly, shown, onImport, onTask }: DrawingEditorProps) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null)
  const [start] = useState(() => startOf(content, viewOnly))
  const { resolvedTheme } = useTheme()
  const maxPicture = useContextInfo().data?.limits.drawing.maxFileBytes
  const root = useRef<HTMLDivElement>(null)

  // Before the editor is taken down: what is not saved is read from it.
  useLayoutEffect(() => (api ? session.attach(editorPort(api, start.elements)) : undefined), [api, session, start])

  // Someone who opened the drawing can go on with the keys; someone who writes elsewhere meanwhile is left alone.
  useEffect(() => {
    if (!api) return
    const panel = root.current?.closest('[data-file-panel], [data-drawing-slot]')
    if (document.activeElement === document.body || document.activeElement === panel) focusDrawing(root.current)
  }, [api])
  useEffect(() => (root.current ? keepFocus(root.current) : undefined), [])

  // A tab parked at desktop size can come back in a phone viewport with every shape beyond the edge.
  // Wait until the editor has measured its new container before fitting the drawing.
  const wasViewOnly = useRef(viewOnly)
  useEffect(() => {
    if (!shown || !api || !root.current?.closest('[data-drawing-slot]')) return
    if (!viewOnly || wasViewOnly.current) {
      wasViewOnly.current = viewOnly
      return
    }
    const fit = () => {
      if (api.getAppState().width !== root.current?.clientWidth) return
      unsubscribe()
      wasViewOnly.current = true
      const viewport = allInView(api.getSceneElements(), { ui: true })?.viewport
      if (viewport) api.setViewport(viewport)
    }
    const unsubscribe = api.onChange(fit)
    fit()
    return unsubscribe
  }, [api, shown, viewOnly])

  const viewTimer = useRef<{ timer: ReturnType<typeof setTimeout>; save: () => void } | null>(null)
  const { id } = content.drawing
  const onScrollChange = useCallback(
    (scrollX: number, scrollY: number, zoom: { value: number }) => {
      const view = root.current && viewOf(root.current, scrollX, scrollY, zoom.value)
      if (!view) return
      if (viewTimer.current) clearTimeout(viewTimer.current.timer)
      const save = () => {
        viewTimer.current = null
        writeView(id, view)
      }
      viewTimer.current = { save, timer: setTimeout(save, VIEW_SAVE_MS) }
    },
    [id],
  )
  useEffect(
    () => () => {
      if (!viewTimer.current) return
      clearTimeout(viewTimer.current.timer)
      viewTimer.current.save()
    },
    [],
  )

  const pens = useRef<string | null>(null)
  const onChange = useCallback(
    (elements: unknown, state: AppState) => {
      session.changed()
      if (!viewOnly) onTask(taskOfChosen(elements as readonly DrawingElement[], state.selectedElementIds))
      const next = pensOf(state)
      const text = JSON.stringify(next)
      if (pens.current !== null && pens.current !== text) writePens(next)
      pens.current = text
    },
    [session, viewOnly, onTask],
  )

  // Only to look at, the editor chooses nothing: a tap on a card is found by its place.
  useEffect(() => {
    if (!api || !viewOnly || !root.current) return
    return onTap(root.current, ({ clientX, clientY }) => onTask(taskAt(api.getSceneElements() as unknown as DrawingElement[], viewportCoordsToSceneCoords({ clientX, clientY }, api.getAppState()))))
  }, [api, viewOnly, onTask])

  const onKeyDownCapture = (event: ReactKeyboardEvent) => {
    if (!isFileKey(event)) return
    event.preventDefault()
    event.stopPropagation()
  }

  const inserting = useRef(false)
  const onDropCapture = (event: ReactDragEvent) => {
    if (inserting.current) return
    const files = [...event.dataTransfer.files]
    const { drawings, rest } = sortDrop(files)
    if (rest === 'insert' && (files.length === 0 || event.shiftKey)) return
    event.preventDefault()
    event.stopPropagation()
    if (rest === 'ignore') {
      drawings.forEach(onImport)
      return
    }
    // With the shift key the editor puts what a file holds into the drawing; without it a picture that carries a drawing takes the place
    // of everything.
    inserting.current = true
    try {
      event.target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: event.dataTransfer, clientX: event.clientX, clientY: event.clientY, shiftKey: true }))
    } finally {
      inserting.current = false
    }
  }

  return (
    <div
      ref={root}
      role="group"
      aria-label={viewOnly ? drawingText.view(name) : drawingText.editor(name)}
      data-own-keys=""
      data-drawing-editor=""
      data-view-only={viewOnly ? '' : undefined}
      className="loop-now-drawing h-full w-full"
      onKeyDownCapture={onKeyDownCapture}
      onDropCapture={onDropCapture}
    >
      <Excalidraw
        initialData={start.data}
        initialState={start.state}
        onInitialize={setApi}
        onChange={onChange}
        onScrollChange={onScrollChange}
        name={name}
        theme={resolvedTheme}
        langCode={locale === 'zh-CN' ? 'zh-CN' : 'en'}
        viewModeEnabled={viewOnly}
        ui={!viewOnly}
        interaction={true}
        handleKeyboardGlobally={false}
        aiEnabled={false}
        validateEmbeddable={false}
        imageOptions={maxPicture === undefined ? undefined : { maxFileSizeBytes: maxPicture }}
        UIOptions={uiOptions}
      >
        <MainMenu>
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.Help />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
    </div>
  )
}

const uiOptions = { canvasActions: { loadScene: false, saveToActiveFile: false, export: false, clearCanvas: false, toggleTheme: false } } as const
