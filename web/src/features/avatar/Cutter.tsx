import { useEffect, useEffectEvent, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { MinusIcon, PlusIcon } from 'lucide-react'
import { Slider } from '@/components/ui/slider'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { moveCut, wholeWidth, widthAt, zoomCut, zoomOf, type Cut } from './cut'
import { drawCut, type Ground, type Picture } from './picture'

// What the square shows, `side` pixels large.
export function CutView({ picture, cut, ground, side, className }: { picture: Picture; cut: Cut; ground: Ground; side: number; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    if (canvas.current) drawCut(canvas.current, picture, cut, ground)
  }, [picture, cut, ground, side])
  return <canvas ref={canvas} aria-hidden="true" width={side} height={side} className={cn('block shrink-0 rounded-[22%]', className)} />
}

// In parts of the square's side.
interface Point { x: number; y: number }
const between = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const apart = (a: Point, b: Point) => Math.max(0.01, Math.hypot(a.x - b.x, a.y - b.y))

const KEY_STEPS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

// The square the avatar is cut out of: the picture is moved with the mouse, a finger or the arrow keys, and made larger or smaller with
// the slider, the wheel, two fingers or + and -.
export function Cutter({ picture, cut, ground, touch, onChange }: { picture: Picture; cut: Cut; ground: Ground; touch: boolean; onChange: (cut: Cut) => void }) {
  const stage = useRef<HTMLDivElement>(null)
  // The fingers (or the mouse) on the square, and how everything lay when the last one came or went: a movement counts from there.
  const fingers = useRef(new Map<number, Point>())
  const from = useRef<{ cut: Cut; points: Point[] }>({ cut, points: [] })
  const loose = picture.transparent

  // A point of the window in parts of the square.
  const at = (event: { clientX: number; clientY: number }): Point => {
    const box = stage.current!.getBoundingClientRect()
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }
  }
  const begin = () => (from.current = { cut, points: [...fingers.current.values()] })
  const onDown = (event: PointerEvent) => {
    if (event.button !== 0 || fingers.current.size > 1) return
    event.currentTarget.setPointerCapture(event.pointerId)
    fingers.current.set(event.pointerId, at(event))
    begin()
  }
  const onMove = (event: PointerEvent) => {
    if (!fingers.current.has(event.pointerId)) return
    fingers.current.set(event.pointerId, at(event))
    const [a, b] = fingers.current.values()
    const { cut: before, points: [a0, b0] } = from.current
    if (!b) return onChange(moveCut(before, a.x - a0.x, a.y - a0.y, picture, loose))
    const middle = between(a0, b0)
    const now = between(a, b)
    const zoomed = zoomCut(before, (before.width * apart(a, b)) / apart(a0, b0), picture, loose, middle.x, middle.y)
    onChange(moveCut(zoomed, now.x - middle.x, now.y - middle.y, picture, loose))
  }
  const onUp = (event: PointerEvent) => {
    if (fingers.current.delete(event.pointerId)) begin()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const step = KEY_STEPS[event.key]
    const by = event.shiftKey ? 0.1 : 0.01
    if (step) onChange(moveCut(cut, step[0] * by, step[1] * by, picture, loose))
    else if (event.key === '+' || event.key === '=') onChange(zoomCut(cut, cut.width * 1.08, picture, loose))
    else if (event.key === '-') onChange(zoomCut(cut, cut.width / 1.08, picture, loose))
    else return
    event.preventDefault()
  }

  // React's own wheel handler may not keep the dialog from scrolling.
  const onWheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault()
    const point = at(event)
    const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
    // Two fingers on a trackpad come as a wheel with Ctrl held, in small steps.
    onChange(zoomCut(cut, cut.width * Math.exp(-event.deltaY * lines * (event.ctrlKey ? 0.01 : 0.002)), picture, loose, point.x, point.y))
  })
  useEffect(() => {
    const element = stage.current!
    const listen = (event: WheelEvent) => onWheel(event)
    element.addEventListener('wheel', listen, { passive: false })
    return () => element.removeEventListener('wheel', listen)
  }, [])

  return (
    <>
      <div
        ref={stage}
        role="group"
        tabIndex={0}
        aria-label={t.avatar.position}
        data-cutter
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onKeyDown={onKeyDown}
        className="relative size-44 cursor-grab touch-none rounded-[22%] bg-surface-subtle outline-none select-none focus-visible:shadow-focus active:cursor-grabbing"
      >
        <CutView picture={picture} cut={cut} ground={ground} side={528} className="size-full" />
        <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[22%] [box-shadow:inset_0_0_0_1px_var(--hairline-strong)]" />
      </div>
      <div className="flex w-44 items-center gap-2 text-ink-500 max-sm:w-full max-sm:max-w-72">
        <MinusIcon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2} />
        <Slider
          aria-label={t.avatar.zoom}
          aria-valuetext={t.avatar.zoomValue((cut.width / wholeWidth(picture)).toFixed(1))}
          value={zoomOf(cut, picture, loose)}
          onChange={(event) => onChange(zoomCut(cut, widthAt(Number(event.target.value), picture, loose), picture, loose))}
          className="flex-1"
        />
        <PlusIcon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2} />
      </div>
      <p className="-mt-1 text-center text-[12.5px] leading-4 text-ink-500">{touch ? t.avatar.dragTouch : t.avatar.drag}</p>
    </>
  )
}
