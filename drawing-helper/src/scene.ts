// A drawing as it comes in a request, opened with the editor's own code, and what a change of it answers.
import { getFontString } from '@excalidraw/common'
import { getCommonBounds, orderByFractionalIndex, Scene } from '@excalidraw/element'
import type { ExcalidrawElement, ExcalidrawTextElement, OrderedExcalidrawElement } from '@excalidraw/element/types'
import { restoreElements } from '@excalidraw/excalidraw'
import { missingIn } from './fonts.ts'

export type Elements = readonly ExcalidrawElement[]
export type Bounds = { x: number; y: number; width: number; height: number }
export type Changed = { changed: Elements; ids: string[]; bounds: Bounds | null; missing?: string[] }

// What an Agent asked for cannot be done; the message is a sentence for the Agent.
export class Refusal extends Error {}

const kinds = new Set(['rectangle', 'ellipse', 'diamond', 'text', 'arrow', 'line', 'freedraw', 'image', 'frame', 'magicframe', 'embeddable', 'iframe', 'stickynote'])
const furthest = 1e7
const isPlace = (value: unknown): value is number => typeof value === 'number' && Math.abs(value) <= furthest
const isPoint = (value: unknown) => Array.isArray(value) && isPlace(value[0]) && isPlace(value[1])

// An element the editor can work with, or null for what is none: one broken element must not keep the others from being drawn.
function readElement(value: unknown): ExcalidrawElement | null {
  const element = value as Record<string, unknown> | null
  if (typeof element !== 'object' || element === null || typeof element.id !== 'string' || !kinds.has(element.type as string)) return null
  if (![element.x, element.y, element.width, element.height].every(isPlace)) return null
  if ('points' in element && !(Array.isArray(element.points) && element.points.every(isPoint))) return null
  if (['line', 'arrow', 'freedraw'].includes(element.type as string) && !element.points) return null
  if (element.type === 'text' && typeof element.text !== 'string') return null
  const list = (name: string) => (Array.isArray(element[name]) ? element[name] : null)
  return { ...element, groupIds: list('groupIds') ?? [], boundElements: list('boundElements') } as unknown as ExcalidrawElement
}

function readElements(value: unknown): Elements {
  if (!Array.isArray(value)) throw new Refusal('"elements" is no list of elements.')
  const elements = new Map<string, ExcalidrawElement>()
  for (const one of value) {
    const element = readElement(one)
    if (element) elements.set(element.id, element)
  }
  return [...elements.values()]
}

// As the editor opens a file: in their order, older ones brought up to date.
const restore = (elements: Elements): Elements => restoreElements(orderByFractionalIndex([...elements] as OrderedExcalidrawElement[]), null)

const round = (value: number, by = 10) => Math.round(value * by) / by

export function boundsOf(elements: Elements): Bounds | null {
  if (!elements.length) return null
  const [left, top, right, bottom] = getCommonBounds(elements)
  return { x: round(left), y: round(top), width: round(right - left), height: round(bottom - top) }
}

const textOf = (element: ExcalidrawElement | undefined) => (element?.type === 'text' ? `${element.fontFamily} ${(element as ExcalidrawTextElement).originalText}` : undefined)

// The characters of these texts that no font here has, each once.
export function missingCharacters(elements: Elements): string[] | undefined {
  const missing = new Set(elements.flatMap((element) => (element.type === 'text' && !element.isDeleted ? missingIn(element.text, getFontString(element)) : [])))
  return missing.size ? [...missing] : undefined
}

export function openScene(value: unknown) {
  const elements = readElements(value)
  const before = new Map(elements.map((element) => [element.id, element]))
  const scene = new Scene(restore(elements))
  return {
    scene,
    // The answer to a change: the elements to save, those the change was about, and the bounds of the whole drawing.
    answer(ids: string[]): Changed {
      const changed = scene.getElementsIncludingDeleted().filter((element) => (['version', 'versionNonce', 'index'] as const).some((name) => before.get(element.id)?.[name] !== element[name]))
      const missing = missingCharacters(changed.filter((element) => textOf(element) !== textOf(before.get(element.id))))
      return { changed, ids, bounds: boundsOf(scene.getNonDeletedElements()), ...(missing && { missing }) }
    },
  }
}

export function elementOf(scene: Scene, id: string): ExcalidrawElement {
  const element = scene.getNonDeletedElement(id)
  if (!element) throw new Refusal(`There is no element with the id "${id}" in the drawing.`)
  return element
}
