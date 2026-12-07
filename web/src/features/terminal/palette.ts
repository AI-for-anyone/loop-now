import type { ITheme } from '@xterm/xterm'
import type { SkinId } from '@/theme/skins'

// The terminal's screen is a dark plate in every skin, so programs' colours read as they were meant to. In Plate it is printed in the
// skin's riso ink: navy paper-coloured text, a pink cursor, a yellow highlight; in Mono it is plain black and white.
const plate: ITheme = {
  background: '#141F4A',
  foreground: '#F3EFE6',
  cursor: '#FF4FA3',
  cursorAccent: '#141F4A',
  selectionBackground: 'rgba(255, 225, 77, 0.38)',
  selectionForeground: '#141F4A',
  black: '#0B1233',
  red: '#FF6B57',
  green: '#3FD69A',
  yellow: '#FFE14D',
  blue: '#7D98FF',
  magenta: '#FF6FB7',
  cyan: '#5AD3E8',
  white: '#E9E3D6',
  brightBlack: '#56628F',
  brightRed: '#FF907F',
  brightGreen: '#7BE8BA',
  brightYellow: '#FFEB85',
  brightBlue: '#A8BAFF',
  brightMagenta: '#FF9CCB',
  brightCyan: '#8EE3F0',
  brightWhite: '#FFFFFF',
}

const mono: ITheme = {
  background: '#0B0B0B',
  foreground: '#EDEDED',
  cursor: '#FFFFFF',
  cursorAccent: '#0B0B0B',
  selectionBackground: 'rgba(255, 255, 255, 0.28)',
  black: '#1C1C1C',
  red: '#F2555A',
  green: '#3DD68C',
  yellow: '#F5D90A',
  blue: '#5B8DEF',
  magenta: '#C77DFF',
  cyan: '#4CC9F0',
  white: '#D4D4D4',
  brightBlack: '#6E6E6E',
  brightRed: '#FF8589',
  brightGreen: '#7CEAB3',
  brightYellow: '#FFE866',
  brightBlue: '#8DB1FF',
  brightMagenta: '#DDA9FF',
  brightCyan: '#86DDF6',
  brightWhite: '#FFFFFF',
}

export function terminalTheme(skin: SkinId): ITheme {
  return skin === 'plate' ? plate : mono
}

// The skin's monospace face, for the terminal (xterm needs a concrete font list, not a CSS variable).
export function terminalFont(): string {
  const fallback = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
  if (typeof document === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement).getPropertyValue('--skin-font-mono').trim()
  return value ? `${value}, ${fallback}` : fallback
}

// Text sizes the font buttons and pinching move between.
export const MIN_FONT = 9
export const MAX_FONT = 28
export const DEFAULT_FONT = 14
export const DEFAULT_FONT_TOUCH = 12
export const clampFont = (size: number) => Math.min(MAX_FONT, Math.max(MIN_FONT, Math.round(size)))
