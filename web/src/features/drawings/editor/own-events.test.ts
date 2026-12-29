import { describe, expect, it, onTestFinished } from 'vitest'
import { isFileKey, onTap, sortDrop } from './own-events'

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

describe('a tap', () => {
  const setup = () => {
    const target = document.createElement('div')
    document.body.append(target)
    const taps: number[] = []
    const end = onTap(target, ({ clientX }) => taps.push(clientX))
    onTestFinished(() => {
      end()
      target.remove()
    })
    const send = (type: string, clientX: number, { id = 1, at = 0 } = {}) => {
      const event = new PointerEvent(type, { bubbles: true, clientX, clientY: 0, pointerId: id, isPrimary: id === 1 })
      Object.defineProperty(event, 'timeStamp', { value: at })
      ;(type === 'pointerdown' ? target : window).dispatchEvent(event)
    }
    return { taps, send, end }
  }

  it('is one finger down and up at one place', () => {
    const { taps, send, end } = setup()
    send('pointerdown', 100)
    send('pointerup', 103, { at: 80 })
    expect(taps).toEqual([103])
    end()
    send('pointerdown', 100)
    send('pointerup', 100)
    expect(taps).toHaveLength(1)
  })

  it('is not moving the drawing, zooming it with two fingers, or holding still', () => {
    const { taps, send } = setup()
    send('pointerdown', 100)
    send('pointerup', 140, { at: 80 })
    send('pointerdown', 100)
    send('pointerdown', 200, { id: 2 })
    send('pointerup', 200, { id: 2, at: 50 })
    send('pointerup', 100, { at: 60 })
    send('pointerdown', 100)
    send('pointerup', 100, { at: 900 })
    send('pointerdown', 100)
    send('pointercancel', 100)
    send('pointerup', 100, { at: 50 })
    expect(taps).toEqual([])
  })
})
