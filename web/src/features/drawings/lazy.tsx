import { lazy, Suspense, type ComponentProps, type ComponentType } from 'react'
import { createPortal } from 'react-dom'
import { useFilePanel } from '@/features/file-panel/panel-context'
import { t } from '@/i18n'
import { loadParts, type Parts } from './load-parts'

// The console without drawings carries next to nothing of them: their rows, tools, dialogs and the connection to the server load when there
// is a drawing, and the editor itself (DrawingView) when one is opened.

// The files of an older version may be gone after an update; then `failed` is there instead and the rest of the page goes on.
const part = (name: Exclude<keyof Parts, 'drawingActions'>, failed: ComponentType = () => null) =>
  lazy(() => loadParts().then((parts) => ({ default: parts[name] as ComponentType<object> }), () => ({ default: failed as ComponentType<object> })))

const Failed = () => (
  <p role="status" className="grid h-full place-items-center p-8 text-center text-[13px] text-ink-500">
    {t.drawings.state.failed}
  </p>
)

function FailedInPanel() {
  const slot = useFilePanel()?.drawingSlot
  return slot ? createPortal(<Failed />, slot.element) : null
}

const Rows = part('DrawingRows')
const PhoneRows = part('PhoneDrawingRows')
const Hosts = part('DrawingHosts', FailedInPanel)
const Tools = part('DrawingPanelTools')
const Dialog = part('DrawingDialog')
const Page = part('DrawingPage', () => (
  <div className="h-dvh">
    <Failed />
  </div>
))

export function DrawingRows(props: ComponentProps<Parts['DrawingRows']>) {
  return <Suspense>{props.drawings.length > 0 && <Rows {...props} />}</Suspense>
}

export function PhoneDrawingRows(props: ComponentProps<Parts['PhoneDrawingRows']>) {
  return <Suspense>{props.drawings.length > 0 && <PhoneRows {...props} />}</Suspense>
}

export function DrawingHosts() {
  return <Suspense>{(useFilePanel()?.openDrawings.size ?? 0) > 0 && <Hosts />}</Suspense>
}

export function DrawingPanelTools(props: ComponentProps<Parts['DrawingPanelTools']>) {
  // As high as the line that comes, so nothing under it moves.
  return (
    <Suspense fallback={<div className="h-10 border-b border-hairline" />}>
      <Tools {...props} />
    </Suspense>
  )
}

export function DrawingDialog(props: ComponentProps<Parts['DrawingDialog']>) {
  return (
    <Suspense>
      <Dialog {...props} />
    </Suspense>
  )
}

export function DrawingPage() {
  return (
    <Suspense>
      <Page />
    </Suspense>
  )
}
