import { describe, expect, it } from 'vitest'
import { isFileKey, sortDrop } from './own-events'

const key = (name: string, more: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key: name, metaKey: true, ...more })
const file = (name: string, type = '') => new File(['x'], name, { type })

describe('keys', () => {
  it('opening and saving files is not offered, everything else is the editor’s', () => {
    expect(isFileKey(key('s'))).toBe(true)
    expect(isFileKey(key('S', { shiftKey: true }))).toBe(true)
    expect(isFileKey(key('o', { metaKey: false, ctrlKey: true }))).toBe(true)
    for (const event of [key('z'), key('s', { metaKey: false }), key('e', { shiftKey: true }), key('o', { metaKey: false })]) expect(isFileKey(event)).toBe(false)
  })
})

describe('dropped files', () => {
  it('drawings become drawings of the project', () => {
    const plan = file('Plan.excalidraw')
    const picture = file('photo.png', 'image/png')
    expect(sortDrop([plan, picture])).toEqual({ drawings: [plan], rest: 'ignore' })
  })

  it('pictures and text go into the drawing', () => {
    expect(sortDrop([file('photo.png', 'image/png')])).toEqual({ drawings: [], rest: 'insert' })
    expect(sortDrop([])).toEqual({ drawings: [], rest: 'insert' })
  })

  it('shape libraries are not taken', () => {
    expect(sortDrop([file('shapes.excalidrawlib')])).toEqual({ drawings: [], rest: 'ignore' })
  })
})
