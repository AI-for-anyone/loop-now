import { describe, expect, it } from 'vitest'
import { fillingWidth, firstCut, moveCut, sameCut, widthAt, zoomCut, zoomOf } from './cut'

const photo = { ratio: 3 / 2 }
const upright = { ratio: 2 / 3 }
const logo = { ratio: 195 / 41 }

describe('how a picture lies in the square', () => {
  it('a photo fills the square from its middle; something transparent is there as a whole', () => {
    const lying = firstCut(photo, false)
    expect([lying.width, lying.x, lying.y]).toEqual([1.5, -0.25, 0])
    const standing = firstCut(upright, false)
    expect(standing.width).toBe(1)
    expect(standing.y).toBeCloseTo(-0.25)
    const whole = firstCut(logo, true)
    expect([whole.width, whole.x]).toEqual([1, 0])
    expect(whole.y).toBeCloseTo((1 - 41 / 195) / 2)
    expect(firstCut(logo, true, true).width).toBe(0.8)
  })

  it('a photo can leave no gap that it could fill; seen as a whole it stays inside', () => {
    const cut = moveCut(firstCut(photo, false), 5, 5, photo, false)
    expect([cut.x, cut.y]).toEqual([0, 0])
    const whole = moveCut(zoomCut(cut, 0, photo, false), 0, 5, photo, false)
    expect(whole.width).toBe(1)
    expect(whole.y).toBeCloseTo(1 / 3)
  })

  it('a part at the edge of a wide logo can be put in the middle and enlarged until it fills the square', () => {
    // The first 57 of 195 units are the sign, the rest is a word.
    const sign = 57 / 195
    const cut = moveCut(zoomCut(firstCut(logo, true), 1 / sign, logo, true), 5, 0, logo, true)
    expect(cut.width * sign).toBeCloseTo(1)
    expect(cut.x).toBe(0.5)
    expect(fillingWidth(logo)).toBeLessThan(8)
  })

  it('zooming keeps the point under the pointer where it is, and ends at 8 times the whole picture', () => {
    const before = firstCut(photo, false)
    const after = zoomCut(before, 3, photo, false, 0.25, 0.75)
    expect((0.25 - after.x) / after.width).toBeCloseTo((0.25 - before.x) / before.width)
    expect((0.75 - after.y) / after.width).toBeCloseTo((0.75 - before.y) / before.width)
    expect(zoomCut(before, 100, photo, false).width).toBe(8)
  })

  it.each([[photo, false], [upright, false], [logo, true]] as const)('the slider goes from the smallest to the largest and back to the same size (%o)', (shape, loose) => {
    for (const zoom of [0, 0.3, 1]) expect(zoomOf({ width: widthAt(zoom, shape, loose), x: 0, y: 0 }, shape, loose)).toBeCloseTo(zoom)
    expect(sameCut(zoomCut(firstCut(shape, loose), widthAt(1, shape, loose), shape, loose), zoomCut(firstCut(shape, loose), 99, shape, loose))).toBe(true)
  })
})
