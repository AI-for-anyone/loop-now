import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useFilePanel, type DrawingSlot } from '@/features/file-panel/panel-context'
import { DrawingView } from './DrawingView'
import { focusDrawing } from './focus'

// How many editors stay as they are, with their undo and their tool, while another drawing or another page is shown.
const KEPT = 3

// The drawings that are open in the panel. An editor lives in an element of its own that is moved: into the panel while its drawing is
// shown, out of sight while it is not. So it is never taken down and built again for a change of tabs or of the page, which would lose
// its undo.
export function DrawingHosts() {
  const panel = useFilePanel()
  // While the panel changes from one drawing to another it still has the place of the former for a moment.
  const slot = panel?.activeTab?.kind === 'drawing' && panel.activeTab.drawingId === panel.drawingSlot?.drawingId ? panel.drawingSlot : null
  return panel && <KeptDrawings slot={slot} open={panel.openDrawings} focusRequest={panel.focusRequest} />
}

export function KeptDrawings({ slot, open, focusRequest, back }: { slot: DrawingSlot | null; open: ReadonlySet<string>; focusRequest?: number; back?: ReactNode }) {
  const [recent, setRecent] = useState<readonly string[]>([])
  const kept = recent.filter((id) => open.has(id))
  if (slot && open.has(slot.drawingId) && kept[0] !== slot.drawingId) setRecent([slot.drawingId, ...kept.filter((id) => id !== slot.drawingId)].slice(0, KEPT))
  else if (kept.length !== recent.length) setRecent(kept)
  // In a steady order: React would move them otherwise.
  return kept.sort().map((id) => <DrawingHost key={id} drawingId={id} slot={slot?.drawingId === id ? slot.element : null} focusRequest={focusRequest} back={back} />)
}

function DrawingHost({ drawingId, slot, focusRequest, back }: { drawingId: string; slot: HTMLElement | null; focusRequest?: number; back?: ReactNode }) {
  const [{ host, parking }] = useState(() => {
    const host = document.createElement('div')
    host.className = 'h-full w-full'
    const parking = document.createElement('div')
    parking.inert = true
    parking.style.cssText = 'position:fixed;left:-20000px;top:0;visibility:hidden;width:800px;height:600px'
    parking.append(host)
    return { host, parking }
  })

  useLayoutEffect(() => {
    document.body.append(parking)
    return () => parking.remove()
  }, [parking])

  useLayoutEffect(() => {
    if (!slot) return
    slot.append(host)
    // Out of sight it keeps its size, so the editor does not lay itself out anew for nothing.
    const observer = new ResizeObserver(() => {
      if (host.clientWidth > 0) Object.assign(parking.style, { width: `${host.clientWidth}px`, height: `${host.clientHeight}px` })
    })
    observer.observe(host)
    return () => {
      observer.disconnect()
      parking.append(host)
    }
  }, [slot, host, parking])

  // The panel took the focus because the drawing was opened: one that was kept goes on with its keys at once. One that is new does so when
  // its editor is there (DrawingEditor).
  useEffect(() => {
    if (!slot) return
    // On a fast double click the tab name can already have focus by the time the route changes.
    if (focusRequest === undefined && !document.activeElement?.closest('[role="tablist"] input')) slot.focus({ preventScroll: true })
    if (document.activeElement === slot || document.activeElement === slot.closest('[data-file-panel]')) focusDrawing(host)
  }, [slot, host, focusRequest])

  return createPortal(<DrawingView drawingId={drawingId} shown={slot !== null} back={back} />, host)
}
