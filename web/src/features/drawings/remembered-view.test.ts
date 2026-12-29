import { expect, it } from 'vitest'
import { readView, writeView } from './remembered-view'

it('remembers where the person was in each drawing, the last 200 of them', () => {
  expect(readView('a')).toBeNull()
  writeView('a', { scrollX: 10, scrollY: -20.5, zoom: 0.5 })
  expect(readView('a')).toEqual({ scrollX: 10, scrollY: -20.5, zoom: 0.5 })
  for (let number = 0; number < 200; number++) writeView(`other-${number}`, { scrollX: 0, scrollY: 0, zoom: 1 })
  expect(readView('a')).toBeNull()
  expect(readView('other-0')).not.toBeNull()
})

it('goes without what cannot be read', () => {
  window.localStorage.setItem('loop-now.drawing-views', '{"a":[1,2],"b":[1,2,0],"c":"x"}')
  for (const id of ['a', 'b', 'c']) expect(readView(id)).toBeNull()
  window.localStorage.setItem('loop-now.drawing-views', 'nothing')
  expect(readView('a')).toBeNull()
})
