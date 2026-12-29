import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useFilePanel } from '@/features/file-panel/panel-context'
import { DrawingView } from './DrawingView'

// How many editors stay as they are, with their undo and their tool, while another drawing or another page is shown.
const KEPT = 3

// The drawings that are open in the panel. An editor lives in an element of its own that is moved: into the panel while its drawing is
// shown, out of sight while it is not. So it is never taken down and built again for a change of tabs or of the page, which would lose
// its undo.
export function DrawingHosts() {
  const panel = useFilePanel()
  const slot = panel?.drawingSlot ?? null
  const [recent, setRecent] = useState<readonly string[]>([])
  if (slot && recent[0] !== slot.drawingId) setRecent([slot.drawingId, ...recent.filter((id) => id !== slot.drawingId)])
  const kept = recent.filter((id) => panel?.openDrawings.has(id)).slice(0, KEPT)
  // In a steady order: React would move them otherwise.
  return [...kept].sort().map((id) => <DrawingHost key={id} drawingId={id} slot={slot?.drawingId === id ? slot.element : null} />)
}

function DrawingHost({ drawingId, slot }: { drawingId: string; slot: HTMLElement | null }) {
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

  return createPortal(<DrawingView drawingId={drawingId} />, host)
}
