import { restoreElements } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { describe, expect, it } from 'vitest'
import { element } from '@/test/drawings'
import type { DrawingElement } from '../session'
import { inOrder } from './as-given'
import { editorPort } from './port'

type Scene = Parameters<typeof restoreElements>[0]

// Of two states with the same version the one with the lower nonce wins; this one loses against every other.
const LAST = 2 ** 31
const shape = (id: string, index: string, more: Partial<DrawingElement> = {}) => element(id, 1, { index, x: 0, y: 0, width: 100, height: 80, ...more })
const changed = (item: DrawingElement, more: Partial<DrawingElement> = {}) => ({ ...item, version: item.version + 1, versionNonce: LAST, ...more })

// The editor's own functions around a scene, without its page: it opens a drawing with restoreElements.
function open(given: readonly DrawingElement[]) {
  let scene: readonly unknown[] = restoreElements(given as unknown as Scene, null, { repairBindings: true, deleteInvisibleElements: true })
  const api = {
    getSceneElementsIncludingDeleted: () => scene,
    getAppState: () => ({}),
    updateScene: ({ elements }: { elements?: readonly unknown[] }) => (scene = elements ?? scene),
  }
  const port = editorPort(api as unknown as ExcalidrawImperativeAPI, given)
  const get = (id: string) => port.elements().find((item) => item.id === id)!
  const versions = () => Object.fromEntries(port.elements().map((item) => [item.id, `${item.version}:${item.versionNonce}`]))
  return { port, get, versions, order: () => port.elements().map((item) => item.id) }
}

describe('a drawing in the editor', () => {
  const [one, two, three] = [shape('one', 'a0', { version: 2, isDeleted: true }), shape('two', 'a1'), shape('three', 'a2')]

  it('shows an element again that comes back after it was deleted', () => {
    // As the server lists them: the deleted ones at the end.
    const editor = open(inOrder([two, three, one]))
    editor.port.apply({ elements: [changed(one, { isDeleted: false })], appState: null, undoable: false })
    expect(editor.get('one').isDeleted).toBe(false)
    expect(editor.order()).toEqual(['one', 'two', 'three'])
  })

  it.each<[string, DrawingElement[]]>([
    ['have the same place', [shape('one', 'a0'), shape('two', 'a0'), shape('three', 'a0')]],
    ['have a place that is none', [shape('one', '1'), shape('two', '2'), shape('three', '3')]],
    ['have a label that is not behind its shape', [shape('one', 'a0', { type: 'text', text: 'Label', fontSize: 20, containerId: 'three' }), two, shape('three', 'a2', { boundElements: [{ type: 'text', id: 'one' }] })]],
  ])('takes a change of each of its elements, also when they %s', (_, given) => {
    for (const item of given) {
      const editor = open(inOrder(given))
      editor.port.apply({ elements: [changed(item, { x: 7 })], appState: null, undoable: false })
      expect(editor.get(item.id).x, item.id).toBe(7)
    }
  })

  it('has the versions the server knows: opening it, and getting all of it again, is no change', () => {
    const given = [shape('two', 'a0'), shape('three', 'a0'), shape('four', '4'), one]
    const known = Object.fromEntries(given.map((item) => [item.id, `${item.version}:${item.versionNonce}`]))
    const editor = open(given)
    expect(editor.versions()).toEqual(known)
    editor.port.apply({ elements: given, appState: null, undoable: false })
    expect(editor.versions()).toEqual(known)
  })
})

it('gives the editor all elements from back to front, so that it moves none of them', () => {
  const given = inOrder([shape('b', 'a1'), shape('c', 'a1V'), shape('x', 'a0', { isDeleted: true }), shape('a', 'Zz', { isDeleted: true }), shape('d', 'b00')])
  expect(given.map((item) => item.id)).toEqual(['a', 'x', 'b', 'c', 'd'])
  expect(restoreElements(given as unknown as Scene, null).map(({ id, index, version }) => ({ id, index, version }))).toEqual(given.map(({ id, index, version }) => ({ id, index, version })))
  // Drawn by two people at the same moment.
  expect(inOrder([shape('2', 'a1'), shape('1', 'a1')]).map((item) => item.id)).toEqual(['1', '2'])
})
