import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useDrawing } from '@/api/drawings'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { drawingText } from '@/i18n/drawing-parts'
import { usePhoneShell } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { useDrawingActions } from './actions'
import { AgentsDrawing } from './AgentsDrawing'
import { later } from './later'
import { useDrawingSession } from './sessions'
import { TaskSlip } from './TaskSlip'
import { useLookAtDrawing } from './use-seen-drawings'

const text = drawingText.state

// In place of a drawing that is not there: what it is, why, and what can be done.
export function DrawingNote({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div role="status" className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
      <div className="grid max-w-[420px] gap-1.5">
        <p className="text-[14px] font-medium text-ink">{title}</p>
        {hint && <p className="text-[13px] leading-relaxed [overflow-wrap:anywhere] text-ink-500">{hint}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center justify-center gap-2">{children}</div>}
    </div>
  )
}

export const Loading = () => <p className="grid h-full place-items-center text-[13px] text-ink-500">{text.loading}</p>

// The editor is large and comes with the first drawing that is opened, at the same time as what is in it.
const useEditor = later(() => import('./editor/DrawingEditor'))

// One drawing, wherever it is shown: the editor, or what is to say in its place. On a phone, and in a window as narrow as one, drawings are
// for looking. shown: false while it is kept out of sight. back: the way out of a page that has only the drawing.
export function DrawingView({ drawingId, shown = true, back }: { drawingId: string; shown?: boolean; back?: ReactNode }) {
  const { session, state } = useDrawingSession(drawingId)
  const editor = useEditor()
  const listed = useDrawing(drawingId)
  const actions = useDrawingActions()
  const phone = usePhoneShell()
  const [taskId, setTaskId] = useState<string | null>(null)
  useLookAtDrawing(listed, shown)

  // One that was gone and is in the list again (undone here or elsewhere, its file moved back) opens again.
  const there = listed !== undefined
  const wasThere = useRef(there)
  const gone = state.phase === 'gone'
  useEffect(() => {
    if (there && !wasThere.current && gone) session?.reopen()
    wasThere.current = there
  }, [there, gone, session])

  const drawing = listed ?? state.drawing
  if (gone)
    return (
      <DrawingNote title={text.gone} hint={text.goneHint}>
        {(state.drawing || back) && (
          <Button type="button" variant="secondary" size="sm" onClick={() => actions.bringBack({ id: drawingId })}>
            {text.bringBack}
          </Button>
        )}
        {back}
      </DrawingNote>
    )
  if (state.phase === 'unreadable') return <DrawingNote title={text.unreadable} hint={drawing ? text.unreadableHint(drawing.path) : undefined}>{back}</DrawingNote>
  if (state.phase === 'too_large') return <DrawingNote title={text.tooLarge} hint={drawing ? text.tooLargeHint(drawing.path) : undefined}>{back}</DrawingNote>
  if (editor === 'failed') return <DrawingNote title={t.drawings.toolsFailed}>{back}</DrawingNote>
  if (!session || !state.content) return state.phase === 'waiting' ? <DrawingNote title={text.waiting} /> : <Loading />
  if (!editor) return <Loading />
  return (
    <div className="group/view relative h-full">
      <editor.default
        session={session}
        content={state.content}
        name={drawing?.name ?? state.content.drawing.name}
        viewOnly={phone}
        shown={shown}
        onImport={(file) => actions.importFile(state.content!.drawing.projectId, file)}
        onTask={setTaskId}
      />
      {/* At the top right; below the editor's toolbar and its hint where they, in the middle, leave too little room beside it. */}
      <div className="@container pointer-events-none absolute inset-x-0 top-0 z-10">
        <div className="flex justify-end px-3 pt-3 @min-[600px]:pt-24 @min-[1000px]:pt-3">
          <AgentsDrawing agents={state.agentsDrawing} />
        </div>
      </div>
      {/* Above what the editor has at its bottom: two rows of tools when it is narrow, else buttons in both corners. */}
      {taskId && (
        <div className="@container pointer-events-none absolute inset-x-0 bottom-0 z-10">
          <div className={cn('flex justify-center px-3 pb-3', !phone && 'pb-[68px] group-has-[.excalidraw--mobile]/view:pb-[126px] @min-[1100px]:pb-4')}>
            <TaskSlip key={taskId} taskId={taskId} changedAt={drawing?.updatedBy.kind === 'platform' ? drawing.updatedAt : undefined} />
          </div>
        </div>
      )}
    </div>
  )
}

// Why what was drawn is not saved, only while that is so.
export function DrawingSaveNote({ drawingId }: { drawingId: string }) {
  const { state } = useDrawingSession(drawingId)
  return (
    <span role="status" data-drawing-save={state.save} className="min-w-0 truncate text-[12px] font-medium text-attention-text empty:hidden">
      {state.save !== 'ok' && drawingText.save[state.save]}
    </span>
  )
}
