import type { AgentColor } from '@/lib/avatar'

// The colors of the characters are their own, the same in every skin and in dark and light. A body runs from `top` to `bottom`; the
// insides of ears are `shade`.
export const FACE_COLORS: Record<AgentColor, { top: string; bottom: string; shade: string }> = {
  coral: { top: '#FF8A73', bottom: '#F2604F', shade: '#BA4A46' },
  amber: { top: '#FFC24D', bottom: '#F59A23', shade: '#BC7327' },
  lime: { top: '#A6DB55', bottom: '#6FB93A', shade: '#5C8A37' },
  mint: { top: '#4FDDB2', bottom: '#1FAF8C', shade: '#228272' },
  sky: { top: '#62C6FF', bottom: '#2C95EA', shade: '#2B70B6' },
  blue: { top: '#7C97FF', bottom: '#4B66EE', shade: '#424EB9' },
  violet: { top: '#B48BFF', bottom: '#8656EA', shade: '#6C42B6' },
  pink: { top: '#FF92C6', bottom: '#EE5D9F', shade: '#B74780' },
  sand: { top: '#E6BC8D', bottom: '#C48F5C', shade: '#996B50' },
  slate: { top: '#A9B7CC', bottom: '#7486A3', shade: '#5F6583' },
}

export const INK = '#1B1420'
export const CREAM = '#FFF1D8'
export const HORN = '#F3D59B'
export const GOLD = '#F2BF45'
export const BEAK = '#FF9D2E'
export const PETAL = '#FF7FB2'
