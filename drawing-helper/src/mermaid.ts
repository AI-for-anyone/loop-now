// Draws a Mermaid diagram as elements, laid out by the editor's own converter.
import { convertToExcalidrawElements, getCommonBounds, normalizeElementOrder } from '@excalidraw/element'
import type { ExcalidrawElement } from '@excalidraw/element/types'
import { parseMermaidToExcalidraw } from '@excalidraw/mermaid-to-excalidraw'
import { detectType } from 'pele/lazy'
import { type Changed, openScene, Refusal } from './scene.ts'

const kinds = 'flowchart, sequence, class, ER, state, gantt, quadrantChart and timeline'
const besideTheRest = 100

export async function mermaid({ elements, mermaid, x, y }: { elements: unknown; mermaid: string; x?: number; y?: number }): Promise<Changed> {
  const { scene, answer } = openScene(elements)
  const source = mermaid.trim().replace(/^```\w*\s*\n([\s\S]*?)\n?\s*```$/, '$1')
  let diagram
  try {
    detectType(source)
    diagram = await parseMermaidToExcalidraw(source)
  } catch (error) {
    throw new Refusal(`The Mermaid source cannot be read: ${(error as Error).message}`)
  }
  // A kind the converter does not know becomes one picture, whose texts and shapes nobody could change.
  if (diagram.elements.some(({ type }) => type === 'image')) throw new Refusal(`A Mermaid diagram of the kind ${/^\s*([\w-]+)/m.exec(source)?.[1] ?? 'given'} cannot be drawn as shapes. These kinds can: ${kinds}. For another one, draw the shapes with add_elements.`)
  const added = normalizeElementOrder(convertToExcalidrawElements(diagram.elements, { regenerateIds: true })).map((element) => ({ ...element, index: null }) as unknown as ExcalidrawElement)
  if (!added.length) throw new Refusal('The Mermaid diagram is empty.')

  const there = scene.getNonDeletedElements()
  const [left, top] = getCommonBounds(added)
  const [, thereTop, thereRight] = there.length ? getCommonBounds(there) : [0, 0, -besideTheRest]
  const dx = (x ?? thereRight + besideTheRest) - left
  const dy = (y ?? thereTop) - top
  scene.replaceAllElements([...scene.getElementsIncludingDeleted(), ...added.map((element) => ({ ...element, x: element.x + dx, y: element.y + dy }))])
  return answer(added.map(({ id }) => id))
}
