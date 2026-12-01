import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { MaximizeIcon, MinusIcon, PlusIcon, XIcon } from 'lucide-react'
import { closeStampClass, overlayClass } from '@/components/ui/dialog-style'
import { t } from '@/i18n'
import type { MermaidDrawing } from './mermaid-renderer'

interface View {
  scale: number
  x: number
  y: number
}

const minScale = 0.1
const maxScale = 8
const step = 1.25
const margin = 24

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

// Places the drawing in a viewport: the whole of it at `scale`, centered on an axis where it fits, otherwise from the top or left edge.
function place(viewport: { width: number; height: number }, size: { width: number; height: number }, scale: number): View {
  const place1 = (room: number, length: number) => (length * scale <= room - 2 * margin ? (room - length * scale) / 2 : margin)
  return { scale, x: place1(viewport.width, size.width), y: place1(viewport.height, size.height) }
}

// The scale at which the whole drawing fits the viewport; 1 while the viewport has no size yet.
function fitScale(viewport: { width: number; height: number }, size: { width: number; height: number }): number {
  if (viewport.width <= 0 || viewport.height <= 0 || size.width <= 0 || size.height <= 0) return 1
  return clamp(Math.min((viewport.width - 2 * margin) / size.width, (viewport.height - 2 * margin) / size.height), minScale, maxScale)
}

// The enlarged diagram over the whole window: it opens at 100% or more (a small diagram grows to fill the window, up to 200%), zooms
// with the buttons, the keyboard (+, -, 0), the wheel or a pinch, and moves by dragging or with the arrow keys. Esc or ✕ closes it,
// and focus goes back to the Enlarge button (the dialog trigger).
export function MermaidEnlarged({ drawing, title, meta, trigger }: { drawing: MermaidDrawing; title: string; meta?: string; trigger: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>
      {open && (
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className={overlayClass} />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className="mermaid-card mermaid-enlarged fixed inset-2 z-50 flex flex-col outline-none sm:inset-6"
            // Focus starts on the drawing, so the zoom and arrow keys work at once.
            onOpenAutoFocus={event => {
              const viewport = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>('[data-mermaid-viewport]')
              if (!viewport) return
              event.preventDefault()
              viewport.focus()
            }}
          >
            <ZoomView drawing={drawing} title={title} meta={meta} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      )}
    </DialogPrimitive.Root>
  )
}

function ZoomView({ drawing, title, meta }: { drawing: MermaidDrawing; title: string; meta?: string }) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 })
  const viewRef = useRef(view)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const size = { width: drawing.width, height: drawing.height }

  const apply = useCallback((next: View) => {
    viewRef.current = next
    setView(next)
  }, [])
  const box = useCallback(() => {
    const rect = viewport?.getBoundingClientRect()
    return { left: rect?.left ?? 0, top: rect?.top ?? 0, width: viewport?.clientWidth ?? 0, height: viewport?.clientHeight ?? 0 }
  }, [viewport])
  // Scales by `factor` around a point of the viewport, so the spot under the pointer stays put.
  const zoomAt = useCallback((factor: number, px: number, py: number) => {
    const current = viewRef.current
    const scale = clamp(current.scale * factor, minScale, maxScale)
    const ratio = scale / current.scale
    apply({ scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio })
  }, [apply])
  const zoomCenter = (factor: number) => {
    const { width, height } = box()
    zoomAt(factor, width / 2, height / 2)
  }
  const fit = () => {
    const room = box()
    apply(place(room, size, fitScale(room, size)))
  }
  const panBy = (dx: number, dy: number) => {
    const current = viewRef.current
    apply({ ...current, x: current.x + dx, y: current.y + dy })
  }

  // The first view, placed as soon as the viewport has its size: at 100%, or larger up to 200% when a small diagram fits.
  const viewportRef = useCallback((element: HTMLDivElement | null) => {
    setViewport(element)
    if (!element) return
    const room = { width: element.clientWidth, height: element.clientHeight }
    const natural = { width: drawing.width, height: drawing.height }
    apply(place(room, natural, clamp(fitScale(room, natural), 1, 2)))
  }, [apply, drawing.width, drawing.height])

  // A native listener, because React's wheel listener is passive and a pinch (a wheel event with ctrlKey) would zoom the page.
  useEffect(() => {
    if (!viewport) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const lines = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1
      const factor = Math.exp(-event.deltaY * lines * (event.ctrlKey ? 0.01 : 0.002))
      const rect = viewport.getBoundingClientRect()
      zoomAt(factor, event.clientX - rect.left, event.clientY - rect.top)
    }
    viewport.addEventListener('wheel', onWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', onWheel)
  }, [viewport, zoomAt])

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const last = pointers.current.get(event.pointerId)
    if (!last) return
    const others = [...pointers.current].filter(([id]) => id !== event.pointerId).map(([, point]) => point)
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (others.length === 0) {
      panBy(event.clientX - last.x, event.clientY - last.y)
      return
    }
    // Two fingers: scale by how far apart they moved, around the point between them, and follow that point.
    const other = others[0]
    const before = Math.hypot(last.x - other.x, last.y - other.y)
    const after = Math.hypot(event.clientX - other.x, event.clientY - other.y)
    const { left, top } = box()
    if (before > 0) zoomAt(after / before, (event.clientX + other.x) / 2 - left, (event.clientY + other.y) / 2 - top)
    panBy((event.clientX - last.x) / 2, (event.clientY - last.y) / 2)
  }
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, () => void> = {
      '+': () => zoomCenter(step),
      '=': () => zoomCenter(step),
      '-': () => zoomCenter(1 / step),
      '0': fit,
      ArrowLeft: () => panBy(48, 0),
      ArrowRight: () => panBy(-48, 0),
      ArrowUp: () => panBy(0, 48),
      ArrowDown: () => panBy(0, -48),
    }
    const action = keys[event.key]
    if (!action || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    action()
  }

  const button = 'mermaid-card-button'
  return (
    <>
      <div className="mermaid-card-head">
        <DialogPrimitive.Title className="mermaid-card-tag">{title}</DialogPrimitive.Title>
        {meta && <span className="mermaid-card-meta">{meta}</span>}
        <span className="min-w-0 truncate text-xs text-ink-500 max-sm:hidden">{t.chat.mermaid.zoomHint}</span>
        <span className="flex-1" />
        <div className="flex items-center gap-1.5">
          <button type="button" className={button} aria-label={t.chat.mermaid.zoomOut} title={t.chat.mermaid.zoomOut} onClick={() => zoomCenter(1 / step)}>
            <MinusIcon aria-hidden="true" className="size-3.5" />
          </button>
          <span role="status" aria-label={t.chat.mermaid.zoomLevel} className="mermaid-card-meta w-11 text-center tabular-nums">{Math.round(view.scale * 100)}%</span>
          <button type="button" className={button} aria-label={t.chat.mermaid.zoomIn} title={t.chat.mermaid.zoomIn} onClick={() => zoomCenter(step)}>
            <PlusIcon aria-hidden="true" className="size-3.5" />
          </button>
          <button type="button" className={button} onClick={fit}>
            <MaximizeIcon aria-hidden="true" className="size-3.5" />
            <span className="max-sm:sr-only">{t.chat.mermaid.fit}</span>
          </button>
        </div>
        <DialogPrimitive.Close className={closeStampClass}>
          <XIcon aria-hidden="true" className="size-[15px]" strokeWidth={2.4} />
          <span className="sr-only">{t.common.close}</span>
        </DialogPrimitive.Close>
      </div>
      <div
        ref={viewportRef}
        data-mermaid-viewport
        tabIndex={0}
        aria-label={title}
        className="mermaid-card-canvas relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden outline-none select-none focus-visible:shadow-focus active:cursor-grabbing"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onKeyDown={onKeyDown}
      >
        <div
          data-mermaid-stage
          className="mermaid-drawing absolute top-0 left-0 origin-top-left"
          style={{ width: `${drawing.width}px`, height: `${drawing.height}px`, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          dangerouslySetInnerHTML={{ __html: drawing.svg }}
        />
      </div>
    </>
  )
}
