import { expect, it } from 'vitest'
import { readView, viewOf, writeView } from './remembered-view'

it('remembers where the person was in each drawing, the last 200 of them', () => {
  expect(readView('a')).toBeNull()
  writeView('a', { x: 10, y: -20.5, zoom: 0.5 })
  expect(readView('a')).toEqual({ x: 10, y: -20.5, zoom: 0.5 })
  for (let number = 0; number < 200; number++) writeView(`other-${number}`, { x: 0, y: 0, zoom: 1 })
  expect(readView('a')).toBeNull()
  expect(readView('other-0')).not.toBeNull()
})

it('goes without what cannot be read', () => {
  window.localStorage.setItem('loop-now.drawing-views', '{"a":[1,2],"b":[1,2,0],"c":"x"}')
  for (const id of ['a', 'b', 'c']) expect(readView(id)).toBeNull()
  window.localStorage.setItem('loop-now.drawing-views', 'nothing')
  expect(readView('a')).toBeNull()
})

it('takes the middle of what is seen, which is the same in a panel and in a window', () => {
  // The point 100, 200 in the middle, at half the size.
  expect(viewOf({ clientWidth: 400, clientHeight: 800 }, 300, 600, 0.5)).toEqual({ x: 100, y: 200, zoom: 0.5 })
  expect(viewOf({ clientWidth: 1600, clientHeight: 1000 }, 1500, 800, 0.5)).toEqual({ x: 100, y: 200, zoom: 0.5 })
  // Out of sight there is no middle.
  expect(viewOf({ clientWidth: 0, clientHeight: 0 }, 5, 5, 1)).toBeNull()
})
