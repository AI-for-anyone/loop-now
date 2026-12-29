// Adds, changes and removes elements as an Agent describes them (internal/drawingtools has the fields). The editor's own code measures the
// labels, attaches the arrows and numbers the order.
import { arrayToMap, DEFAULT_FONT_SIZE, DEFAULT_ZOOM, FONT_FAMILY, getFontString, getLineHeight, randomId, ROUNDNESS } from '@excalidraw/common'
import {
  bindBindingElement, bumpVersion, computeContainerDimensionForBoundText, convertToExcalidrawElements, fixBindingsAfterDeletion, getBoundTextElement, getCommonBounds, getContainerElement, getElementsInNewFrame,
  getFrameChildren, isArrowElement, isBindableElement, isBoundToContainer, isElbowArrow, isFrameLikeElement, isLinearElement, isStickyNoteElement, isTextElement, measureText, newElementWith, normalizeText, redrawTextBoundingBox, type Scene,
  syncMovedIndices, unbindBindingElement, updateBoundArrow, updateBoundElements, wrapText,
} from '@excalidraw/element'
import type { ExcalidrawElementSkeleton } from '@excalidraw/element'
import type { ExcalidrawArrowElement, ExcalidrawBindableElement, ExcalidrawElement, ExcalidrawTextElement, NonDeleted } from '@excalidraw/element/types'
import { type LocalPoint, pointFrom } from '@excalidraw/math'
import { type Changed, elementOf, openScene, Refusal } from './scene.ts'

type Point = [x: number, y: number]
type Style = {
  strokeColor?: string; backgroundColor?: string; fillStyle?: string; strokeWidth?: number; strokeStyle?: string; roughness?: number; opacity?: number; rounded?: boolean
  fontSize?: number; fontFamily?: keyof typeof fonts; textAlign?: 'left' | 'center' | 'right'; link?: string; locked?: boolean; groupIds?: string[]
}
type Place = { x?: number; y?: number; width?: number; height?: number; angle?: number; points?: Point[] }
type Words = { text?: string; label?: string; name?: string; startArrowhead?: string; endArrowhead?: string }
export type New = Style & Place & Words & { id?: string; type: string; start?: string; end?: string; elbowed?: boolean; children?: string[] }
export type Update = Style & Place & Words & { id: string; start?: string | null; end?: string | null }
// `called` is what a refusal calls it: its id, or its place in the list when it was given none.
type Named = New & { id: string; called: string }

const fonts = { hand: FONT_FAMILY.Excalifont, normal: FONT_FAMILY.Nunito, code: FONT_FAMILY['Comic Shanns'] }

// A shape without a size: its label is wrapped at this width, with this much room around it, and it is at least this large.
const labelWidth = 260
const labelRoom = { width: 16, height: 12 }
const smallest = { width: 100, height: 60 }
const frameRoom = 24
const betweenParallelArrows = 28

const given = <T extends object>(fields: T): Partial<T> => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>
const arrowhead = (name: string | undefined) => (name === 'none' ? null : name)

function roundness(type: string, rounded: boolean | undefined) {
  if (rounded === undefined) return undefined
  return !rounded || type === 'ellipse' ? null : { type: type === 'rectangle' ? ROUNDNESS.ADAPTIVE_RADIUS : ROUNDNESS.PROPORTIONAL_RADIUS }
}

// Arrows

const centre = ({ x, y, width, height }: ExcalidrawElement): Point => [x + width / 2, y + height / 2]
const isNear = ([x, y]: Point, element: ExcalidrawElement, distance = 16) => x >= element.x - distance && x <= element.x + element.width + distance && y >= element.y - distance && y <= element.y + element.height + distance

const quoted = (id: string) => `"${id}"`

function attachable(scene: Scene, id: string, arrow: string) {
  const element = elementOf(scene, id)
  if (!isBindableElement(element)) throw new Refusal(`The arrow ${arrow} cannot be attached to "${id}" (${element.type}).`)
  return element as NonDeleted<ExcalidrawBindableElement>
}

// The middle of the side that faces the other element.
function facingSide(element: ExcalidrawElement, other: ExcalidrawElement): Point {
  const [x, y] = centre(element)
  const [otherX, otherY] = centre(other)
  const gapX = Math.abs(otherX - x) - (element.width + other.width) / 2
  const gapY = Math.abs(otherY - y) - (element.height + other.height) / 2
  return gapX >= gapY ? [x + (Math.sign(otherX - x) * element.width) / 2, y] : [x, y + (Math.sign(otherY - y) * element.height) / 2]
}

// Where an attached arrow aims: at the centres, or beside them when other arrows connect the same two.
function aim(scene: Scene, arrow: { id: string; elbowed: boolean }, start: ExcalidrawElement, end: ExcalidrawElement): [Point, Point] {
  if (arrow.elbowed) return [facingSide(start, end), facingSide(end, start)]
  const from = centre(start)
  const to = centre(end)
  const connects = (one: ExcalidrawArrowElement, first: string, second: string) => one.startBinding?.elementId === first && one.endBinding?.elementId === second
  const others = scene.getNonDeletedElements().filter((one) => isArrowElement(one) && one.id !== arrow.id && one.points.length === 2 && (connects(one, start.id, end.id) || connects(one, end.id, start.id))).length
  const length = Math.hypot(to[0] - from[0], to[1] - from[1])
  if (!others || !length) return [from, to]
  // To the two sides in turn, the same sides whichever way they point.
  const offset = betweenParallelArrows * Math.ceil(others / 2) * (others % 2 ? 1 : -1) * (start.id < end.id ? 1 : -1)
  const aside = { x: (-(to[1] - from[1]) / length) * offset, y: ((to[0] - from[0]) / length) * offset }
  const move = ([x, y]: Point, { width, height }: ExcalidrawElement): Point => [x + Math.max(-width * 0.4, Math.min(width * 0.4, aside.x)), y + Math.max(-height * 0.4, Math.min(height * 0.4, aside.y))]
  return [move(from, start), move(to, end)]
}

// An arrow's points in the drawing, for what it is attached to and the points it was given.
function route(scene: Scene, arrow: { id: string; called: string; elbowed: boolean }, start: ExcalidrawElement | null, end: ExcalidrawElement | null, points: Point[] | null): Point[] {
  if (!points) {
    if (!start || !end) throw new Refusal(`The arrow ${arrow.called} needs "start" and "end", or "x", "y" and "points".`)
    if (start.id === end.id) throw new Refusal(`The arrow ${arrow.called} starts and ends at the same element: give it "x", "y" and "points" to draw the loop.`)
    return aim(scene, arrow, start, end)
  }
  // An end that was given somewhere else than at its element aims at the element.
  const last = points.length - 1
  return points.map((point, at) => (at === 0 && start && !isNear(point, start) ? centre(start) : at === last && end && !isNear(point, end) ? centre(end) : point))
}

const local = (points: Point[]) => ({ x: points[0]![0], y: points[0]![1], points: points.map(([x, y]) => pointFrom<LocalPoint>(x - points[0]![0], y - points[0]![1])) })
const extent = (points: Point[], axis: 0 | 1) => Math.max(...points.map((point) => point[axis])) - Math.min(...points.map((point) => point[axis]))

type Ends = Record<'start' | 'end', NonDeleted<ExcalidrawBindableElement> | null>
function attach(scene: Scene, arrow: ExcalidrawArrowElement, ends: Ends) {
  for (const end of ['start', 'end'] as const) if (ends[end]) bindBindingElement(arrow as NonDeleted<ExcalidrawArrowElement>, ends[end], 'orbit', end, scene, DEFAULT_ZOOM)
}

// Puts the ends of an attached arrow at the outlines of its shapes, and its label in its middle.
function settle(scene: Scene, arrow: ExcalidrawArrowElement) {
  const elements = scene.getNonDeletedElementsMap()
  if (arrow.startBinding || arrow.endBinding) updateBoundArrow(arrow as NonDeleted<ExcalidrawArrowElement>, scene, elements, undefined, false)
  const label = getBoundTextElement(arrow, elements)
  if (label) redrawTextBoundingBox(label, arrow, scene)
}

// Adding

function sizeForLabel({ type, width, height, fontSize = DEFAULT_FONT_SIZE, fontFamily = 'hand' }: New, text: string) {
  const css = getFontString({ fontSize, fontFamily: fonts[fontFamily] })
  const size = measureText(wrapText(text, css, labelWidth), css, getLineHeight(fonts[fontFamily]))
  const fit = (side: 'width' | 'height') => Math.max(smallest[side], Math.ceil(computeContainerDimensionForBoundText(size[side] + labelRoom[side] * 2, type as 'rectangle')))
  // With a given width the label can need more lines; the shape grows then.
  return { width: width ?? fit('width'), height: height ?? fit('height') }
}

// The element in the form the editor makes elements from.
function skeleton({ rounded, fontFamily, fontSize, textAlign, startArrowhead, endArrowhead, start: _start, end: _end, children: _children, called: _called, label, text, ...element }: Named, more: object = {}): ExcalidrawElementSkeleton {
  const { type } = element
  const linear = type === 'arrow' || type === 'line'
  const words = given({ fontSize, textAlign, fontFamily: fontFamily && fonts[fontFamily] })
  return given({
    ...element,
    ...(label && ['rectangle', 'ellipse', 'diamond'].includes(type) ? sizeForLabel({ ...element, fontSize, fontFamily }, label) : {}),
    ...(type === 'text' ? { text, ...words } : { label: label ? { text: label, ...words } : undefined }),
    ...(linear ? { startArrowhead: arrowhead(startArrowhead), endArrowhead: arrowhead(endArrowhead) } : {}),
    roundness: roundness(type, rounded ?? ['rectangle', 'diamond', 'arrow'].includes(type)),
    ...more,
  }) as unknown as ExcalidrawElementSkeleton
}

// Their place in the order is given when all of them are there.
const make = (skeletons: ExcalidrawElementSkeleton[]): ExcalidrawElement[] => convertToExcalidrawElements(skeletons, { regenerateIds: false }).map((element) => ({ ...element, index: null }) as unknown as ExcalidrawElement)

// The points it was given, in the drawing. A width and height do for a straight one.
function givenPoints({ called, x, y, width, height, points }: Named): Point[] | null {
  const offsets = points ?? (width !== undefined || height !== undefined ? [[0, 0], [width ?? 0, height ?? 0]] as Point[] : null)
  if (!offsets) return null
  if (x === undefined || y === undefined) throw new Refusal(`${called} needs "x" and "y".`)
  return offsets.map(([dx, dy]) => [x + dx, y + dy])
}

const noLabel = (called: string, type: string) => new Refusal(`${called}${called.includes(type) ? '' : ` (${type})`} cannot have a label${type === 'frame' ? '; its title is its "name"' : ''}.`)

function check(scene: Scene, all: Named[]) {
  const ids = new Set<string>()
  for (const { id, called, type, x, y, text, label } of all) {
    if (ids.has(id)) throw new Refusal(`Two of the elements have the id "${id}".`)
    ids.add(id)
    if (scene.getNonDeletedElement(id)) throw new Refusal(`There is already an element with the id "${id}": change it with update_elements, or use another id.`)
    if (type === 'text' && !text) throw new Refusal(`The text ${called} needs "text".`)
    if (label && (type === 'line' || type === 'frame')) throw noLabel(called, type)
    if (!['arrow', 'line', 'frame'].includes(type) && (x === undefined || y === undefined)) throw new Refusal(`${called} needs "x" and "y".`)
  }
}

export function add({ elements, add: wanted, layer = 'top' }: { elements: unknown; add: New[]; layer?: 'top' | 'bottom' }): Changed {
  const { scene, answer } = openScene(elements)
  // What an Agent calls the words of an element is taken either way.
  const all: Named[] = wanted.map((one, at) => ({ ...one, id: one.id || randomId(), called: one.id ? quoted(one.id) : `Element ${at + 1} (${one.type})`, ...(one.type === 'text' ? { text: one.text ?? one.label, label: undefined } : { text: undefined, label: one.label ?? one.text }) }))
  check(scene, all)
  const ids = new Set(all.map(({ id }) => id))
  const ofType = (type: string) => all.filter((one) => one.type === type)

  // The id of a deleted element can be used again.
  const deleted = scene.getElementsIncludingDeleted().filter(({ id }) => ids.has(id))
  const there = scene.getElementsIncludingDeleted().filter(({ id }) => !ids.has(id))
  scene.replaceAllElements(there)

  const made = new Map<string, ExcalidrawElement[]>() // by the id of the one asked for: it, and its label
  const create = (skeletons: ExcalidrawElementSkeleton[]) => {
    const created = make(skeletons)
    let owner = ''
    for (const element of created) {
      if (ids.has(element.id)) made.set((owner = element.id), [])
      made.get(owner)!.push(element)
    }
    scene.replaceAllElements([...scene.getElementsIncludingDeleted(), ...created])
  }

  create(all.filter(({ type }) => type !== 'arrow' && type !== 'frame').map((one) => {
    if (one.type !== 'line') return skeleton(one)
    const points = givenPoints(one)
    if (!points) throw new Refusal(`The line ${one.called} needs "points".`)
    return skeleton(one, { ...local(points), width: extent(points, 0), height: extent(points, 1) })
  }))

  // Before the arrows, which can point at frames.
  const frameOfArrow = new Map<string, string>()
  const arrows = new Set(ofType('arrow').map(({ id }) => id))
  for (const frame of ofType('frame')) addFrame(scene, frame, create, (id) => arrows.has(id) && frameOfArrow.set(id, frame.id))

  const ends = new Map(ofType('arrow').map((arrow) => [arrow.id, { start: arrow.start ? attachable(scene, arrow.start, arrow.called) : null, end: arrow.end ? attachable(scene, arrow.end, arrow.called) : null }]))
  const given = new Map(ofType('arrow').map((arrow) => [arrow.id, givenPoints(arrow)]))
  const way = (arrow: Named) => route(scene, { id: arrow.id, called: arrow.called, elbowed: !!arrow.elbowed }, ends.get(arrow.id)!.start, ends.get(arrow.id)!.end, given.get(arrow.id)!)
  create(ofType('arrow').map((arrow) => {
    const points = way(arrow)
    return skeleton(arrow, { ...local(points), width: extent(points, 0), height: extent(points, 1) })
  }))
  for (const one of ofType('arrow')) {
    const arrow = scene.getElement(one.id) as ExcalidrawArrowElement
    // Once more, now that the arrows before it are attached: one that connects the same two goes beside them.
    scene.mutateElement(arrow, local(way(one)))
    const { start, end } = ends.get(one.id)!
    attach(scene, arrow, { start, end })
    settle(scene, arrow)
    const frameId = frameOfArrow.get(one.id) ?? (start?.frameId && start.frameId === end?.frameId ? start.frameId : null)
    if (frameId) for (const element of made.get(one.id)!) scene.mutateElement(element, { frameId })
  }

  const added = all.flatMap(({ id }) => made.get(id)!).map(({ id }) => scene.getElement(id)!)
  scene.replaceAllElements(syncMovedIndices(layer === 'bottom' ? [...added, ...there] : [...there, ...added], arrayToMap(added)))
  for (const { id, version } of deleted) {
    const element = scene.getElement(id)!
    if (element.version <= version) bumpVersion(element, version)
  }
  return answer(all.map(({ id }) => id))
}

function addFrame(scene: Scene, { id, called, name, locked, children: childIds, x, y, width, height }: Named, create: (skeletons: ExcalidrawElementSkeleton[]) => void, isArrow: (id: string) => unknown) {
  const children = (childIds ?? []).filter((child) => !isArrow(child)).map((child) => elementOf(scene, child))
  for (const child of children) if (isFrameLikeElement(child)) throw new Refusal(`A frame cannot be inside a frame ("${child.id}").`)
  let box = { x, y, width, height }
  if (children.length) {
    const [left, top, right, bottom] = getCommonBounds(children)
    box = { x: x ?? left - frameRoom, y: y ?? top - frameRoom, width: width ?? right + frameRoom - (x ?? left - frameRoom), height: height ?? bottom + frameRoom - (y ?? top - frameRoom) }
  } else if (Object.values(box).includes(undefined)) throw new Refusal(`The frame ${called} needs "children", or "x", "y", "width" and "height".`)
  create([given({ type: 'frame', id, name, locked, children: [], ...box }) as unknown as ExcalidrawElementSkeleton])
  const frame = scene.getElement(id)!
  const elements = scene.getNonDeletedElementsMap()
  // Without a list, what lies in it, as when a person draws a frame around something.
  const inside = childIds ? children : isFrameLikeElement(frame) ? getElementsInNewFrame(scene.getNonDeletedElements(), frame, elements) : []
  for (const child of inside) for (const element of [child, getBoundTextElement(child, elements)]) if (element) scene.mutateElement(element, { frameId: id })
}

// Changing

function changeText(scene: Scene, text: ExcalidrawTextElement, change: Omit<Update, 'id'>, words: string | undefined) {
  const container = getContainerElement(text, scene.getNonDeletedElementsMap())
  const fontFamily = change.fontFamily ? fonts[change.fontFamily] : undefined
  const before = { width: text.width, x: text.x }
  const written = words && normalizeText(words) // tabs as spaces, like what a person pastes
  scene.mutateElement(text, given({
    text: written,
    originalText: written,
    fontSize: change.fontSize,
    // The size from which the text of a sticky note shrinks.
    baseFontSize: container && isStickyNoteElement(container) ? change.fontSize : undefined,
    fontFamily,
    lineHeight: fontFamily ? getLineHeight(fontFamily) : undefined,
    textAlign: change.textAlign,
    strokeColor: change.strokeColor,
    opacity: change.opacity,
    // A given width makes a text wrap.
    ...(!container && change.width !== undefined ? { width: change.width, autoResize: false } : {}),
  }))
  redrawTextBoundingBox(text, container, scene)
  // It grows away from the side it is aligned to.
  const share = { left: 0, center: 0.5, right: 1 }[text.textAlign as string] ?? 0
  if (!container && text.autoResize && change.x === undefined) scene.mutateElement(text, { x: before.x - (text.width - before.width) * share })
}

function addLabel(scene: Scene, container: ExcalidrawElement, text: string) {
  // The editor makes labels together with a shape; the shape of the same size it makes here is not used.
  const { id, type, x, y, width, height, strokeColor, frameId, boundElements } = container
  const label = make([skeleton({ type, id, called: '', x, y, width, height, strokeColor, label: text })]).find(isTextElement)!
  const element = { ...label, frameId } as ExcalidrawElement
  const elements = [...scene.getElementsIncludingDeleted()] as ExcalidrawElement[]
  elements.splice(scene.getElementIndex(id) + 1, 0, element)
  scene.replaceAllElements(syncMovedIndices(elements, arrayToMap([element])))
  scene.mutateElement(container, { boundElements: [...(boundElements ?? []), { type: 'text', id: element.id }] })
}

function removeFrom(scene: Scene, ids: ReadonlySet<string>): string[] {
  const elements = scene.getNonDeletedElementsMap()
  const deleted: ExcalidrawElement[] = []
  const next = scene.getElementsIncludingDeleted().map((element) => {
    if (element.isDeleted) return element
    const container = isBoundToContainer(element) ? getContainerElement(element, elements) : null
    if (ids.has(element.id) || (container && ids.has(container.id))) {
      deleted.push(newElementWith(element, { isDeleted: true }))
      return deleted.at(-1)!
    }
    return element.frameId && ids.has(element.frameId) ? newElementWith(element, { frameId: null }) : element
  })
  fixBindingsAfterDeletion(next, deleted)
  scene.replaceAllElements(next)
  return deleted.map(({ id }) => id)
}

function changeArrow(scene: Scene, arrow: ExcalidrawArrowElement, { x = arrow.x, y = arrow.y, points, start, end }: Update) {
  if (points) scene.mutateElement(arrow, local(points.map(([dx, dy]) => [x + dx, y + dy])))
  if (start === undefined && end === undefined) return
  const elements = scene.getNonDeletedElementsMap()
  const next = (id: string | null | undefined, bound: string | undefined) => {
    if (id !== undefined) return id ? attachable(scene, id, quoted(arrow.id)) : null // "" or null lets go
    return ((bound && elements.get(bound)) || null) as NonDeleted<ExcalidrawBindableElement> | null
  }
  const ends = { start: next(start, arrow.startBinding?.elementId), end: next(end, arrow.endBinding?.elementId) }
  if (start !== undefined) unbindBindingElement(arrow, 'start', scene)
  if (end !== undefined) unbindBindingElement(arrow, 'end', scene)
  if (!ends.start && !ends.end) return
  // Drawn anew between what it connects, unless it goes a way of its own.
  const ownWay = points || !ends.start || !ends.end || (arrow.points.length > 2 && !isElbowArrow(arrow))
  scene.mutateElement(arrow, local(route(scene, { id: arrow.id, called: quoted(arrow.id), elbowed: isElbowArrow(arrow) }, ends.start, ends.end, ownWay ? arrow.points.map(([dx, dy]) => [arrow.x + dx, arrow.y + dy]) : null)))
  attach(scene, arrow, ends)
}

function changeOne(scene: Scene, element: ExcalidrawElement, change: Update) {
  if (isFrameLikeElement(element)) {
    const dx = (change.x ?? element.x) - element.x
    const dy = (change.y ?? element.y) - element.y
    if (dx || dy) for (const child of getFrameChildren(scene.getNonDeletedElements(), element.id)) scene.mutateElement(child, { x: child.x + dx, y: child.y + dy })
  }
  const linear = isLinearElement(element)
  const arrow = isArrowElement(element)
  const text = isTextElement(element)
  if (!arrow && (change.start !== undefined || change.end !== undefined)) throw new Refusal(`"${element.id}" (${element.type}) is no arrow: it has no "start" or "end".`)
  // A line gets its size from its points.
  const stretch = (to: number | undefined, from: number) => (to === undefined || !from ? 1 : to / from)
  const points = linear && !change.points && (change.width !== undefined || change.height !== undefined) ? element.points.map(([x, y]) => pointFrom<LocalPoint>(x * stretch(change.width, element.width), y * stretch(change.height, element.height))) : undefined
  scene.mutateElement(element, given({
    x: change.x,
    y: change.y,
    angle: arrow ? undefined : change.angle,
    ...(linear ? { points, startArrowhead: arrowhead(change.startArrowhead), endArrowhead: arrowhead(change.endArrowhead) } : text ? {} : { width: change.width, height: change.height }),
    ...(isStickyNoteElement(element) ? { baseHeight: change.height } : {}),
    ...(isFrameLikeElement(element) ? { name: change.name } : {}),
    strokeColor: change.strokeColor,
    backgroundColor: change.backgroundColor,
    fillStyle: change.fillStyle,
    strokeWidth: change.strokeWidth,
    strokeStyle: change.strokeStyle,
    roughness: change.roughness,
    opacity: change.opacity,
    roundness: text ? undefined : roundness(element.type, change.rounded),
    link: change.link,
    locked: change.locked,
    groupIds: change.groupIds,
  }) as Partial<ExcalidrawElement>)
  if (arrow) changeArrow(scene, element, change)
  else if (linear && change.points) scene.mutateElement(element, local(change.points.map(([x, y]) => [element.x + x, element.y + y])))

  if (text) return changeText(scene, element, change, change.text ?? change.label)
  const words = change.label ?? change.text
  const label = () => getBoundTextElement(elementOf(scene, element.id), scene.getNonDeletedElementsMap())
  const now = label()
  if (now && words === '') return void removeFrom(scene, new Set([now.id]))
  if (!now && words) {
    if (element.type === 'line' || isFrameLikeElement(element)) throw noLabel(quoted(element.id), element.type)
    addLabel(scene, elementOf(scene, element.id), words)
  }
  const next = label()
  // The x and width are those of the shape.
  if (next) changeText(scene, next, { ...change, x: undefined, width: undefined }, words)
}

export function update({ elements, updates }: { elements: unknown; updates: Update[] }): Changed {
  const { scene, answer } = openScene(elements)
  // What follows others comes after them: arrows last, frames first.
  const rank = ({ id }: Update) => {
    const element = elementOf(scene, id)
    return isFrameLikeElement(element) ? 0 : isArrowElement(element) ? 2 : 1
  }
  for (const [, change] of updates.map((change) => [rank(change), change] as const).sort(([a], [b]) => a - b)) changeOne(scene, elementOf(scene, change.id), change)

  const ids = new Set(updates.map(({ id }) => id))
  for (const element of scene.getNonDeletedElements()) if (ids.has(element.id) || (element.frameId && ids.has(element.frameId))) updateBoundElements(element, scene)
  for (const id of ids) {
    const arrow = scene.getNonDeletedElement(id)
    if (isArrowElement(arrow)) settle(scene, arrow)
  }
  return answer([...ids])
}

export function remove({ elements, ids, all }: { elements: unknown; ids?: string[]; all?: boolean }): Changed {
  const { scene, answer } = openScene(elements)
  const wanted: string[] = all ? scene.getNonDeletedElements().map(({ id }) => id) : (ids ?? [])
  for (const id of wanted) elementOf(scene, id)
  return answer(removeFrom(scene, new Set(wanted)))
}
