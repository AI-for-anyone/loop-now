import { isDrawingFile } from '../is-drawing-file'

// The editor's keys for opening a file and saving one to disk (⌘O, ⌘S, ⇧⌘S): a drawing here is saved by itself.
export function isFileKey(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey && ['s', 'o'].includes(event.key.toLowerCase())
}

// What to do with files dropped on an open drawing. An .excalidraw file becomes a drawing of its own and never takes the place of the open
// one; everything else is put into the open one.
export function sortDrop(files: readonly File[]): { drawings: File[]; rest: 'insert' | 'ignore' } {
  const drawings = files.filter((file) => isDrawingFile(file.name))
  return { drawings, rest: drawings.length > 0 || files.some((file) => /\.excalidrawlib$/i.test(file.name)) ? 'ignore' : 'insert' }
}

// How far a finger may slip, and how long it may rest, for a touch to be a tap.
const TAP_PX = 10
const TAP_MS = 500

type Pointer = Pick<PointerEvent, 'clientX' | 'clientY'>

// Tells where a drawing that is only looked at is tapped: one finger or the mouse, down and up at one place. Moving and zooming it are no
// taps. The return value ends it.
export function onTap(target: HTMLElement, tapped: (at: Pointer) => void): () => void {
  let start: { id: number; x: number; y: number; at: number } | null = null
  const fingers = new Set<number>()
  const down = (event: PointerEvent) => {
    // The first finger begins anew, whatever became of those before it.
    if (event.isPrimary) fingers.clear()
    fingers.add(event.pointerId)
    start = fingers.size === 1 && event.button === 0 ? { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp } : null
  }
  const up = (event: PointerEvent) => {
    fingers.delete(event.pointerId)
    const from = start
    start = null
    if (from?.id === event.pointerId && event.timeStamp - from.at < TAP_MS && Math.hypot(event.clientX - from.x, event.clientY - from.y) < TAP_PX) tapped(event)
  }
  const cancel = (event: PointerEvent) => {
    fingers.delete(event.pointerId)
    start = null
  }
  // Before the editor has them: it may keep them to itself.
  const options = { capture: true }
  target.addEventListener('pointerdown', down, options)
  window.addEventListener('pointerup', up, options)
  window.addEventListener('pointercancel', cancel, options)
  return () => {
    target.removeEventListener('pointerdown', down, options)
    window.removeEventListener('pointerup', up, options)
    window.removeEventListener('pointercancel', cancel, options)
  }
}
