// What the phone key row sends, and how its sticky Ctrl and Alt change the next key typed on the phone's keyboard.

export type ArrowKey = 'up' | 'down' | 'left' | 'right'

const arrowFinal: Record<ArrowKey, string> = { up: 'A', down: 'B', right: 'C', left: 'D' }

// An arrow key: ESC [ A, or ESC O A while the program asked for application cursor keys (vim, less and the like).
export function arrowSequence(key: ArrowKey, applicationCursor: boolean, alt = false): string {
  const seq = `${applicationCursor ? '\x1bO' : '\x1b['}${arrowFinal[key]}`
  return alt ? `\x1b${seq}` : seq
}

// Ctrl with a character: letters and @[\]^_ become their control codes (Ctrl-C is \x03), Ctrl-? is DEL, Ctrl-Space is NUL; anything else
// is sent as it is.
export function withCtrl(char: string): string {
  if (char.length !== 1) return char
  if (char === ' ' || char === '2') return '\x00'
  if (char === '?') return '\x7f'
  const code = char.toUpperCase().charCodeAt(0)
  if (code >= 0x40 && code <= 0x5f) return String.fromCharCode(code & 0x1f)
  return char
}

export type Modifiers = { ctrl: boolean; alt: boolean }

// Applies the sticky modifiers to what the phone's keyboard typed: Ctrl turns a single character into its control code, Alt puts ESC
// before it. Returns what to send and whether the modifiers were used up.
export function applyModifiers(data: string, mods: Modifiers): { data: string; used: boolean } {
  if (!mods.ctrl && !mods.alt) return { data, used: false }
  let out = data
  if (mods.ctrl && [...data].length === 1) out = withCtrl(data)
  if (mods.alt) out = `\x1b${out}`
  return { data: out, used: true }
}

// The keys of the row that send something fixed.
export const ESC = '\x1b'
export const TAB = '\t'
export const SYMBOLS = ['|', '~', '/', '-'] as const
