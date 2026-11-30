import { DARK_COLORS, LIGHT_COLORS, resolveTheme } from './tokens'

describe('theme tokens', () => {
  it('resolves light tokens by default and for light scheme', () => {
    expect(resolveTheme('light').mode).toBe('light')
    expect(resolveTheme(null).mode).toBe('light')
    expect(resolveTheme(undefined).mode).toBe('light')
    expect(resolveTheme('light').colors).toEqual(LIGHT_COLORS)
  })

  it('resolves dark tokens for dark scheme', () => {
    const dark = resolveTheme('dark')
    expect(dark.mode).toBe('dark')
    expect(dark.colors).toEqual(DARK_COLORS)
    expect(dark.colors.surfaceCanvas).toBe('#000000')
    expect(dark.colors.ink).toBe('#EDEDED')
  })

  it('provides matching token keys in light and dark palettes', () => {
    expect(Object.keys(LIGHT_COLORS).sort()).toEqual(Object.keys(DARK_COLORS).sort())
  })
})
