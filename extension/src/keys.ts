// Turns a key name such as "Enter", "Control+a" or "Meta+Shift+z" into the Chrome DevTools Protocol key events that
// press it (Input.dispatchKeyEvent).

export interface KeyPress {
  key: string
  code: string
  keyCode: number
  // modifiers: Alt 1, Control 2, Meta 4, Shift 8.
  modifiers: number
  // text is what the key types (none with Control, Alt or Meta held).
  text: string
  // commands are the editing commands macOS needs for shortcuts such as Meta+a (Chrome does not run them from the key
  // events alone there).
  commands: string[]
}

const MODIFIERS: Record<string, number> = {
  alt: 1,
  option: 1,
  control: 2,
  ctrl: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
}

const NAMED: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  insert: { key: 'Insert', code: 'Insert', keyCode: 45 },
}

// Editing shortcuts on macOS (with Meta) and the command each runs.
const MAC_COMMANDS: Record<string, string> = {
  a: 'selectAll',
  c: 'copy',
  v: 'paste',
  x: 'cut',
  z: 'undo',
  'shift+z': 'redo',
}

const PUNCTUATION: Record<string, [string, number]> = {
  '-': ['Minus', 189],
  '=': ['Equal', 187],
  '[': ['BracketLeft', 219],
  ']': ['BracketRight', 221],
  '\\': ['Backslash', 220],
  ';': ['Semicolon', 186],
  "'": ['Quote', 222],
  ',': ['Comma', 188],
  '.': ['Period', 190],
  '/': ['Slash', 191],
  '`': ['Backquote', 192],
}

// parseKey reads a key with its modifiers joined by "+"; mac says whether this computer is a Mac. It throws on a key it
// does not know.
export function parseKey(spec: string, mac: boolean): KeyPress {
  const parts = spec.split('+').map((p) => p.trim())
  // "Control++" means the plus key.
  if (spec.endsWith('++')) {
    parts.splice(parts.length - 2, 2, '+')
  }
  const name = parts.pop() ?? ''
  let modifiers = 0
  for (const m of parts) {
    const bit = MODIFIERS[m.toLowerCase()]
    if (bit === undefined) throw new Error(`"${m}" is not a modifier key (use Alt, Control, Meta or Shift).`)
    modifiers |= bit
  }
  if (name === '') throw new Error('No key given.')
  const named = NAMED[name.toLowerCase()]
  let press: KeyPress
  if (named) {
    press = { key: named.key, code: named.code, keyCode: named.keyCode, modifiers, text: named.text ?? '', commands: [] }
  } else if (/^f([1-9]|1[0-2])$/i.test(name)) {
    const n = Number(name.slice(1))
    press = { key: `F${n}`, code: `F${n}`, keyCode: 111 + n, modifiers, text: '', commands: [] }
  } else if ([...name].length === 1) {
    const shift = (modifiers & 8) !== 0
    let ch = name
    let code: string
    let keyCode: number
    if (/^[a-z]$/i.test(ch)) {
      code = `Key${ch.toUpperCase()}`
      keyCode = ch.toUpperCase().charCodeAt(0)
      ch = shift ? ch.toUpperCase() : ch.toLowerCase()
    } else if (/^[0-9]$/.test(ch)) {
      code = `Digit${ch}`
      keyCode = ch.charCodeAt(0)
    } else if (PUNCTUATION[ch]) {
      ;[code, keyCode] = PUNCTUATION[ch]
    } else {
      code = ''
      keyCode = 0
    }
    press = { key: ch, code, keyCode, modifiers, text: ch, commands: [] }
  } else {
    throw new Error(`"${name}" is not a key name this tool knows (such as Enter, Tab, Escape, ArrowDown, PageDown, F5 or a single character).`)
  }
  // With Control, Alt or Meta the key is a shortcut and types nothing.
  if ((modifiers & 7) !== 0) press.text = ''
  if (mac && (modifiers & 4) !== 0 && (modifiers & 3) === 0) {
    const k = ((modifiers & 8) !== 0 ? 'shift+' : '') + press.key.toLowerCase()
    const command = MAC_COMMANDS[k]
    if (command) press.commands = [command]
  }
  return press
}

// keyEvents are the two events that press and release the key, as Input.dispatchKeyEvent parameters.
export function keyEvents(p: KeyPress): Record<string, unknown>[] {
  const base = { modifiers: p.modifiers, key: p.key, code: p.code, windowsVirtualKeyCode: p.keyCode, nativeVirtualKeyCode: p.keyCode }
  const down: Record<string, unknown> = { ...base, type: p.text ? 'keyDown' : 'rawKeyDown' }
  if (p.text) {
    down.text = p.text
    down.unmodifiedText = p.text
  }
  if (p.commands.length > 0) down.commands = p.commands
  return [down, { ...base, type: 'keyUp' }]
}
