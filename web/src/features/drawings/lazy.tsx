import type { ComponentProps, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ROWS_SHOWN, treeItemClass, treeListClass } from '@/app/left-side/side-row'
import { useFilePanel } from '@/features/file-panel/panel-context'
import { t } from '@/i18n'
import { later } from './later'
import { loadParts, type Parts } from './load-parts'

// The console without drawings carries next to nothing of them: their rows, tools, dialogs and the connection to the server load when there
// is a drawing, and the editor itself (DrawingView) when one is opened.

const useParts = later(loadParts)

// Shows something of the parts once they are there. When they cannot be had, `failed` is there instead and the rest of the page goes on.
function WithParts({ children, meanwhile = null, failed = null }: { children: (parts: Parts) => ReactNode; meanwhile?: ReactNode; failed?: ReactNode }) {
  const parts = useParts()
  if (!parts) return meanwhile
  return parts === 'failed' ? failed : children(parts)
}

const Failed = () => (
  <p role="status" className="grid h-full place-items-center p-8 text-center text-[13px] text-ink-500">
    {t.drawings.toolsFailed}
  </p>
)

function FailedInPanel() {
  const slot = useFilePanel()?.drawingSlot
  return slot ? createPortal(<Failed />, slot.element) : null
}

function FailedPage() {
  return (
    <div className="h-dvh">
      <Failed />
    </div>
  )
}

// As high as the line and the rows that come, so that the Agents below them stay where they are.
const place = ({ drawings, open }: { drawings: readonly unknown[]; open: boolean }, row: number, gap = 0) => ({
  height: row + (open ? Math.min(drawings.length, ROWS_SHOWN + 1) * (gap + row) : 0),
})

export function DrawingRows(props: ComponentProps<Parts['DrawingRows']>) {
  if (props.drawings.length === 0) return null
  const meanwhile = (
    <div className={treeListClass}>
      <div className={treeItemClass(props.last)} style={place(props, 32)} />
    </div>
  )
  return <WithParts meanwhile={meanwhile}>{(parts) => <parts.DrawingRows {...props} />}</WithParts>
}

export function PhoneDrawingRows(props: ComponentProps<Parts['PhoneDrawingRows']>) {
  return props.drawings.length > 0 && <WithParts meanwhile={<div style={place(props, 44, 2)} />}>{(parts) => <parts.PhoneDrawingRows {...props} />}</WithParts>
}

export function DrawingHosts() {
  return (useFilePanel()?.openDrawings.size ?? 0) > 0 && <WithParts failed={<FailedInPanel />}>{(parts) => <parts.DrawingHosts />}</WithParts>
}

export function DrawingPanelTools(props: ComponentProps<Parts['DrawingPanelTools']>) {
  // As high as the line that comes, so nothing under it moves.
  return <WithParts meanwhile={<div className="h-10 border-b border-hairline" />}>{(parts) => <parts.DrawingPanelTools {...props} />}</WithParts>
}

export function DrawingDialog(props: ComponentProps<Parts['DrawingDialog']>) {
  return <WithParts>{(parts) => <parts.DrawingDialog {...props} />}</WithParts>
}

export function DrawingPage() {
  return <WithParts failed={<FailedPage />}>{(parts) => <parts.DrawingPage />}</WithParts>
}
