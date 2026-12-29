// Where the person was in each drawing, and what they draw with (color, width, font…), kept in this browser. Where: the point of the drawing
// in the middle of what they saw, not at a corner, because the panel and a page of its own differ in size.
export interface RememberedView {
  x: number
  y: number
  zoom: number
}

// The view of an editor of this size; null while it is out of sight.
export function viewOf({ clientWidth, clientHeight }: Pick<HTMLElement, 'clientWidth' | 'clientHeight'>, scrollX: number, scrollY: number, zoom: number): RememberedView | null {
  return clientWidth > 0 && clientHeight > 0 ? { x: clientWidth / 2 / zoom - scrollX, y: clientHeight / 2 / zoom - scrollY, zoom } : null
}

const VIEWS_KEY = 'loop-now.drawing-views'
const PENS_KEY = 'loop-now.drawing-pens'
const MAX_VIEWS = 200

function read(key: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? '{}')
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function write(key: string, value: Record<string, unknown>) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Without storage the drawing is fitted into view again next time.
  }
}

export function readView(drawingId: string): RememberedView | null {
  const view = read(VIEWS_KEY)[drawingId]
  if (!Array.isArray(view) || view.length !== 3 || !view.every((number) => typeof number === 'number' && Number.isFinite(number)) || view[2] <= 0) return null
  const [x, y, zoom] = view as [number, number, number]
  return { x, y, zoom }
}

export function writeView(drawingId: string, { x, y, zoom }: RememberedView) {
  const views = read(VIEWS_KEY)
  delete views[drawingId]
  // The drawings looked at last stay.
  write(VIEWS_KEY, Object.fromEntries([...Object.entries(views), [drawingId, [x, y, zoom]]].slice(-MAX_VIEWS)))
}

export const readPens = () => read(PENS_KEY)
export const writePens = (pens: Record<string, unknown>) => write(PENS_KEY, pens)
