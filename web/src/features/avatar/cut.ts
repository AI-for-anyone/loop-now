// Where a picture lies in the square: its drawn width, and its left and top edge, all in parts of the square's side.
export interface Cut { width: number; x: number; y: number }

// Width divided by height.
export interface Shape { ratio: number }

export const ZOOM = 8

// The width at which all of the picture is just visible, and the one at which it just fills the square.
export const wholeWidth = ({ ratio }: Shape) => Math.min(1, ratio)
export const fillingWidth = ({ ratio }: Shape) => Math.max(1, ratio)

// The smallest: all of a photo, and of something transparent a little less, so that it can have room around it.
const least = (shape: Shape, loose: boolean) => wholeWidth(shape) * (loose ? 0.7 : 1)

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

// A photo leaves no gap that it could fill; something with a transparent ground, such as a logo, may stand anywhere as long as the middle
// of the square is still on it, so that a part of it can be put in the middle with room around.
function settle({ width, x, y }: Cut, shape: Shape, loose: boolean): Cut {
  const edge = (at: number, size: number) => (loose ? clamp(at, 0.5 - size, 0.5) : clamp(at, Math.min(0, 1 - size), Math.max(0, 1 - size)))
  return { width, x: edge(x, width), y: edge(y, width / shape.ratio) }
}

// How a picture lies at first: a photo fills the square, something transparent is there as a whole, with room around it when it
// stands on a ground.
export function firstCut(shape: Shape, loose: boolean, grounded = false): Cut {
  const width = loose ? wholeWidth(shape) * (grounded ? 0.8 : 1) : Math.min(fillingWidth(shape), ZOOM * wholeWidth(shape))
  return { width, x: (1 - width) / 2, y: (1 - width / shape.ratio) / 2 }
}

export const moveCut = (cut: Cut, dx: number, dy: number, shape: Shape, loose: boolean) => settle({ ...cut, x: cut.x + dx, y: cut.y + dy }, shape, loose)

// Makes the picture `width` wide; the point (px, py) of the square stays where it is.
export function zoomCut(cut: Cut, width: number, shape: Shape, loose: boolean, px = 0.5, py = 0.5): Cut {
  const next = clamp(width, least(shape, loose), wholeWidth(shape) * ZOOM)
  const by = next / cut.width
  return settle({ width: next, x: px - (px - cut.x) * by, y: py - (py - cut.y) * by }, shape, loose)
}

// The slider goes in equal steps of growth: 0 is the smallest, 1 the largest.
const span = (shape: Shape, loose: boolean) => (wholeWidth(shape) * ZOOM) / least(shape, loose)
export const zoomOf = (cut: Cut, shape: Shape, loose: boolean) => Math.log(cut.width / least(shape, loose)) / Math.log(span(shape, loose))
export const widthAt = (zoom: number, shape: Shape, loose: boolean) => least(shape, loose) * span(shape, loose) ** zoom

export const sameCut = (a: Cut, b: Cut) => Math.abs(a.width - b.width) < 1e-6 && Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6
