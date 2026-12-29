import { useState, type DragEvent, type MouseEvent } from 'react'
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { drawingPath, type Drawing } from '@/api/drawings'
import { NavIcon } from '@/components/NavIcon'
import { useDrawingActions } from '@/features/drawings/actions'
import { isDrawingFile } from '@/features/drawings/is-drawing-file'
import { DrawingMenu } from '@/features/drawings/DrawingMenu'
import { DrawingTabIcon } from '@/features/drawings/DrawingTabIcon'
import { UnseenDot } from '@/features/drawings/UnseenDot'
import { useUnseenDrawing } from '@/features/drawings/use-seen-drawings'
import { useShownDrawing } from '@/features/drawings/use-shown-drawing'
import { isPlainClick } from '@/features/file-panel/open-file'
import { t } from '@/i18n'
import { drawingText } from '@/i18n/drawing-parts'
import { navRowClass } from '@/lib/nav-row'
import { cn } from '@/lib/utils'
import { sideRowClass, treeItemClass, treeListClass } from './side-row'
import { RowName } from './SideRow'

const text = drawingText
const { unseen: unseenText } = t.agentDrawings
const DRAWINGS_SHOWN = 5

const moreClass =
  'flex h-8 w-full cursor-pointer items-center rounded-[8px] pr-3 pl-[34px] text-left text-[12px] text-sidebar-group outline-none hover:bg-sidebar-hover hover:text-sidebar-fg focus-visible:shadow-focus'

// Which rows have the dot. The drawing that is shown is being looked at; folded, the line stands for its rows.
function useUnseenRows(project: Pick<Schemas['Project'], 'name'>, drawings: readonly Drawing[], current: string | null, open: boolean) {
  const isUnseen = useUnseenDrawing()
  const unseen = (drawing: Drawing) => drawing.id !== current && isUnseen(drawing)
  const foldDot = !open && drawings.some(unseen)
  return { unseen, foldDot, foldName: [text.list(project.name), drawings.length, ...(foldDot ? [t.agentDrawings.unseenInside] : [])].join(' · ') }
}

// A plain click opens the drawing at the right; with ⌘ or the middle button the browser opens its own page.
function useOpenDrawing(onSelect?: () => void) {
  const { open } = useDrawingActions()
  return (drawingId: string) => (event: MouseEvent) => {
    if (!isPlainClick(event)) return
    event.preventDefault()
    onSelect?.()
    open(drawingId)
  }
}

// The drawings of a project, after its Agents: a line that folds them, like the one of its tasks, then a row for each, the last changed one
// first. An .excalidraw file dropped on the line becomes a drawing. Their buttons come up under the pointer; on a touch screen they are
// always there, like those of the other rows.
export function DrawingRows({
  project,
  drawings,
  open,
  reachable,
  onOpenChange,
  onCreate,
  onSelect,
}: {
  project: Schemas['Project']
  drawings: readonly Drawing[]
  open: boolean
  reachable: boolean
  onOpenChange: (projectId: string, open: boolean) => void
  onCreate: (projectId: string) => void
  onSelect?: () => void
}) {
  const { importFile } = useDrawingActions()
  const [all, setAll] = useState(false)
  const [dropping, setDropping] = useState(false)
  const current = useShownDrawing()
  const openDrawing = useOpenDrawing(onSelect)
  const { unseen, foldName, foldDot } = useUnseenRows(project, drawings, current, open)
  const shown = all ? drawings : drawings.slice(0, DRAWINGS_SHOWN)
  const more = drawings.length > DRAWINGS_SHOWN
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon

  const onDragOver = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDropping(true)
  }
  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    setDropping(false)
    const files = [...event.dataTransfer.files]
    const mine = files.filter((file) => isDrawingFile(file.name))
    if (mine.length > 0) onOpenChange(project.id, true)
    // One that is no drawing says so itself.
    ;(mine.length > 0 ? mine : files.slice(0, 1)).forEach((file) => importFile(project.id, file))
  }

  return (
    <div className={treeListClass}>
      <div className={treeItemClass(true)}>
        <div className="group/line relative" onDragOver={onDragOver} onDragLeave={() => setDropping(false)} onDrop={onDrop}>
          <button
            type="button"
            aria-expanded={open}
            aria-label={foldName}
            title={dropping ? text.dropHere : undefined}
            data-drawings-fold
            onClick={() => onOpenChange(project.id, !open)}
            className={cn(
              sideRowClass(false),
              'text-[12px] leading-4 text-sidebar-group group-hover/line:bg-sidebar-hover hover:text-sidebar-fg pointer-coarse:pr-8',
              dropping && 'bg-sidebar-hover text-sidebar-fg shadow-[inset_0_0_0_1.5px_var(--riso-blue)]',
            )}
          >
            <Chevron aria-hidden="true" className="size-3.5 justify-self-center" strokeWidth={2} />
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate">{dropping ? text.dropHere : text.heading}</span>
              {foldDot && !dropping && <UnseenDot />}
            </span>
            <span aria-hidden="true" className="min-w-4 text-center tabular-nums not-pointer-coarse:group-hover/line:opacity-0 not-pointer-coarse:group-has-[:focus-visible]/line:opacity-0">
              {drawings.length}
            </span>
          </button>
          {!dropping && (
            <button
              type="button"
              aria-label={text.createIn(project.name)}
              title={text.createIn(project.name)}
              disabled={!reachable}
              onClick={() => onCreate(project.id)}
              className="absolute top-1 right-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-[4px] text-sidebar-muted opacity-0 outline-none pointer-coarse:opacity-100 group-hover/line:opacity-100 group-has-[:focus-visible]/line:opacity-100 hover:text-sidebar-fg focus-visible:shadow-focus disabled:pointer-events-none disabled:text-sidebar-muted/40"
            >
              <NavIcon name="plus" className="size-3.5 [stroke-width:2.2]" />
            </button>
          )}
        </div>
        {open && (
          <ul aria-label={text.list(project.name)} className={treeListClass}>
            {shown.map((drawing, index) => (
              <DrawingRow key={drawing.id} drawing={drawing} current={drawing.id === current} unseen={unseen(drawing)} last={!more && index === shown.length - 1} onClick={openDrawing(drawing.id)} />
            ))}
            {more && (
              <li className={treeItemClass(true)}>
                <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className={moreClass}>
                  {all ? text.less : text.more(drawings.length - DRAWINGS_SHOWN)}
                </button>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  )
}

function DrawingRow({ drawing, current, unseen, last, onClick }: { drawing: Drawing; current: boolean; unseen: boolean; last: boolean; onClick: (event: MouseEvent) => void }) {
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <li className={cn('group/drawing', treeItemClass(last))}>
      <a
        href={drawingPath(drawing.id)}
        onClick={onClick}
        aria-current={current ? 'true' : undefined}
        aria-label={unseen ? unseenText(drawing.name) : undefined}
        title={drawing.name}
        className={cn(sideRowClass(current), 'pointer-coarse:pr-8', !current && (menuOpen ? 'bg-sidebar-hover' : 'group-hover/drawing:bg-sidebar-hover'))}
      >
        <DrawingTabIcon className="size-3.5 justify-self-center text-sidebar-group" />
        <RowName tone="rest" current={current}>
          <span className={cn('min-w-0 truncate not-pointer-coarse:group-hover/drawing:pr-5 not-pointer-coarse:group-has-[:focus-visible]/drawing:pr-5', menuOpen && 'not-pointer-coarse:pr-5')}>{drawing.name}</span>
        </RowName>
        {unseen && (
          <span className={cn('flex w-4 justify-center not-pointer-coarse:group-hover/drawing:opacity-0 not-pointer-coarse:group-has-[:focus-visible]/drawing:opacity-0', menuOpen && 'not-pointer-coarse:opacity-0')}>
            <UnseenDot />
          </span>
        )}
      </a>
      <DrawingMenu
        drawing={drawing}
        label={text.actions(drawing.name)}
        open={menuOpen}
        onOpenChange={setMenuOpen}
        className={cn(
          'absolute top-1 right-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-[4px] text-sidebar-muted outline-none hover:text-sidebar-fg focus-visible:shadow-focus',
          menuOpen ? 'opacity-100' : 'opacity-0 pointer-coarse:opacity-100 group-hover/drawing:opacity-100 group-has-[:focus-visible]/drawing:opacity-100',
        )}
        iconClassName="size-3.5"
      />
    </li>
  )
}

// The drawings on a phone, one level below their line: they hang on a line of their own, which stands under the middle of its chevron, as the
// Agents hang below their project.
const phoneBranchClass = 'ml-[19px] flex min-w-0 flex-col gap-0.5 border-l border-sidebar-border pl-2.5'

// The same in the phone's drawer, with its taller rows. On a phone drawings are for looking: there is nothing to make or change.
export function PhoneDrawingRows({
  project,
  drawings,
  open,
  onOpenChange,
  onSelect,
}: {
  project: Schemas['Project']
  drawings: readonly Drawing[]
  open: boolean
  onOpenChange: (projectId: string, open: boolean) => void
  onSelect?: () => void
}) {
  const [all, setAll] = useState(false)
  const current = useShownDrawing()
  const openDrawing = useOpenDrawing(onSelect)
  const { unseen, foldName, foldDot } = useUnseenRows(project, drawings, current, open)
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon
  const lineClass = 'flex h-11 w-full min-w-0 cursor-pointer items-center gap-2 rounded-ticket px-2 text-left text-[13px] text-sidebar-group outline-none focus-visible:shadow-focus'
  return (
    <>
      <button type="button" aria-expanded={open} aria-label={foldName} onClick={() => onOpenChange(project.id, !open)} className={lineClass}>
        <span className="grid w-6 shrink-0 place-items-center">
          <Chevron aria-hidden="true" className="size-3.5" strokeWidth={2} />
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="truncate">{text.heading}</span>
          {foldDot && <UnseenDot />}
        </span>
        <span aria-hidden="true" className="min-w-9 text-center tabular-nums">
          {drawings.length}
        </span>
      </button>
      {open && (
        <ul aria-label={text.list(project.name)} className={phoneBranchClass}>
          {(all ? drawings : drawings.slice(0, DRAWINGS_SHOWN)).map((drawing) => (
            <li key={drawing.id} className="min-w-0">
              <a
                href={drawingPath(drawing.id)}
                onClick={openDrawing(drawing.id)}
                aria-current={drawing.id === current ? 'true' : undefined}
                aria-label={unseen(drawing) ? unseenText(drawing.name) : undefined}
                title={drawing.name}
                className={cn(navRowClass(drawing.id === current), 'h-11 rounded-ticket text-[15px]')}
              >
                <span className="grid w-6 shrink-0 place-items-center text-sidebar-group">
                  <DrawingTabIcon className="size-4" />
                </span>
                <span className="min-w-0 flex-1 truncate">{drawing.name}</span>
                {unseen(drawing) && (
                  <span className="flex min-w-9 justify-center">
                    <UnseenDot />
                  </span>
                )}
              </a>
            </li>
          ))}
          {drawings.length > DRAWINGS_SHOWN && (
            <li>
              <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className={cn(lineClass, 'pl-[41px]')}>
                {all ? text.less : text.more(drawings.length - DRAWINGS_SHOWN)}
              </button>
            </li>
          )}
        </ul>
      )}
    </>
  )
}
