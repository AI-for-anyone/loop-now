// Where the person was in each drawing (position and zoom), and what they draw with (color, width, font…), kept in this browser.
export interface RememberedView {
  scrollX: number
  scrollY: number
  zoom: number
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
  const [scrollX, scrollY, zoom] = view as [number, number, number]
  return { scrollX, scrollY, zoom }
}

export function writeView(drawingId: string, { scrollX, scrollY, zoom }: RememberedView) {
  const views = read(VIEWS_KEY)
  delete views[drawingId]
  // The drawings looked at last stay.
  write(VIEWS_KEY, Object.fromEntries([...Object.entries(views), [drawingId, [scrollX, scrollY, zoom]]].slice(-MAX_VIEWS)))
}

export const readPens = () => read(PENS_KEY)
export const writePens = (pens: Record<string, unknown>) => write(PENS_KEY, pens)
