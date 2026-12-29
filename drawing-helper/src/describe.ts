// Says what is in a drawing, for an Agent: what it can name in its own changes, and no more.
import { isTextElement } from '@excalidraw/element'
import type { ExcalidrawElement, ExcalidrawTextElement } from '@excalidraw/element/types'
import { boundsOf, openScene } from './scene.ts'

const round = (value: number) => Math.round(value * 10) / 10

function describeOne(element: ExcalidrawElement, label: ExcalidrawTextElement | undefined, changed: boolean) {
  const { id, type, x, y, width, height, angle, strokeColor, backgroundColor, frameId, groupIds, locked } = element
  const own = isTextElement(element) ? element : undefined
  const text = own ?? label
  return {
    id,
    type,
    x: round(x),
    y: round(y),
    width: round(width),
    height: round(height),
    ...(angle && { angle: Math.round(angle * 1000) / 1000 }),
    ...(text && { [own ? 'text' : 'label']: text.originalText, fontSize: round(text.fontSize) }),
    // Those of a stroke drawn by hand are many and say nothing; those of a straight arrow are its place and size.
    ...((type === 'line' || type === 'arrow') && element.points.length > 2 && { points: element.points.map(([x, y]) => [round(x), round(y)]) }),
    ...('startBinding' in element && element.startBinding && { start: element.startBinding.elementId }),
    ...('endBinding' in element && element.endBinding && { end: element.endBinding.elementId }),
    strokeColor,
    ...(backgroundColor !== 'transparent' && { backgroundColor }),
    ...('name' in element && element.name && { name: element.name }),
    ...(frameId && { frame: frameId }),
    ...(groupIds.length && { groupIds }),
    ...(locked && { locked }),
    ...(changed && { changed }),
  }
}

export function describe({ elements, ids, marked }: { elements: unknown; ids?: string[]; marked?: string[] }) {
  const all = openScene(elements).scene.getNonDeletedElements()
  const known = new Set(all.map(({ id }) => id))
  // A label is said with its shape.
  const labels = new Map(all.filter(isTextElement).filter(({ containerId }) => containerId && known.has(containerId)).map((label) => [label.containerId!, label]))
  const wanted = ids && new Set(ids)
  const isMarked = new Set(marked)
  const said = all
    .filter((element) => !(isTextElement(element) && element.containerId && labels.get(element.containerId) === element) && (!wanted || wanted.has(element.id)))
    .map((element) => describeOne(element, labels.get(element.id), isMarked.has(element.id) || isMarked.has(labels.get(element.id)?.id ?? '')))
  return { elements: said, bounds: boundsOf(all) }
}
