import type { DrawingElement } from '../session'

// The editor repairs the elements it is given: one that does not stand where its place (index) says gets another place, a label goes behind
// its shape. It counts that as a change, one version more, though nobody changed anything and the server never hears of it. The next real
// change of someone else then has the same version, chance decides between the two, and what was brought back is gone again.

type Stamped = Pick<DrawingElement, 'id' | 'version' | 'versionNonce' | 'updated'>

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

// From back to front, the deleted ones among the others: that way the editor finds nothing to repair in most drawings.
export const inOrder = (elements: readonly DrawingElement[]): DrawingElement[] => [...elements].sort((a, b) => compare(a.index ?? '', b.index ?? '') || compare(a.id, b.id))

// What the editor made of the elements it was given, with the versions they came with.
export function withVersionsOf<E extends Stamped>(given: readonly DrawingElement[], made: readonly E[]): readonly E[] {
  const before = new Map(given.map((element) => [element.id, element]))
  const isRepaired = (element: E) => element.version !== (before.get(element.id) ?? element).version
  if (!made.some(isRepaired)) return made
  return made.map((element) => {
    if (!isRepaired(element)) return element
    const { version, versionNonce, updated } = before.get(element.id)!
    return { ...element, version, versionNonce: versionNonce ?? 0, updated }
  })
}
