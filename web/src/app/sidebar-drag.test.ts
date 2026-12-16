import { describe, expect, it } from 'vitest'
import { gapAt, isNoMove, landingIndex } from './sidebar-drag'

describe('where a dragged sidebar row lands', () => {
  const rows = [0, 1, 2].map((index) => ({ top: index * 36, bottom: index * 36 + 34 }))

  it('picks the gap before the first row whose middle is below the pointer, clamped to the list', () => {
    expect(gapAt(rows, -500)).toBe(0)
    expect(gapAt(rows, 16)).toBe(0)
    expect(gapAt(rows, 18)).toBe(1)
    expect(gapAt(rows, 60)).toBe(2)
    expect(gapAt(rows, 5000)).toBe(3)
  })

  it('does nothing in the gaps next to the row itself, and lands one higher when dropped below it', () => {
    expect(isNoMove({ list: 'l', from: 1, gap: 1, lineTop: 0 })).toBe(true)
    expect(isNoMove({ list: 'l', from: 1, gap: 2, lineTop: 0 })).toBe(true)
    expect(landingIndex({ list: 'l', from: 0, gap: 3, lineTop: 0 })).toBe(2)
    expect(landingIndex({ list: 'l', from: 2, gap: 0, lineTop: 0 })).toBe(0)
  })
})
