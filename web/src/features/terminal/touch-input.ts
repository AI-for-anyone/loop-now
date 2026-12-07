// Typing on a phone's or tablet's on-screen keyboard. Keyboards like Gboard do not send keys there: they edit a text
// field (composing words, correcting, capitalizing), and xterm's own handling of that (key code 229, then comparing its
// hidden field's text a moment later) loses characters when keys come quickly. On touch screens the terminal therefore
// takes typing from its own field and, on every change, sends the difference from what it sent before: the characters
// added, and a DEL (backspace) for each one taken away. Reading the whole field each time loses nothing however fast the
// keys come, and a correction the keyboard makes reaches the shell as the same edit.
// While the keyboard composes (Pinyin letters before a character is picked, and other input methods like it), nothing is
// sent: the letters are only shown, and what the keyboard commits goes to the shell once it is final, as on a desktop.

// The field always starts with this, so a backspace with nothing typed still removes something and is seen.
export const SENTINEL = ' '
// The field starts over after a line is sent, or once it holds this much (never while a word is being composed).
const MAX_FIELD = 256

const DEL = '\x7f'

export type TouchInputEvents = {
  // Text typed (Enter as \r); a single character may still take the sticky Ctrl or Alt.
  text: (data: string) => void
  // Bytes that are not text: backspaces, keys of a hardware keyboard.
  raw: (data: string) => void
  // Pasted text, for the terminal's own paste (bracketed when the program asked for it).
  paste: (text: string) => void
  // Whether the program asked for application cursor keys.
  applicationCursor: () => boolean
  // The text being composed, not sent yet, to show at the cursor; '' once the keyboard committed or dropped it.
  composing: (text: string) => void
}

// The keys of a hardware keyboard (on a tablet) that do not edit text.
function keySequence(event: KeyboardEvent, applicationCursor: boolean): string | null {
  const arrows: Record<string, string> = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D' }
  if (arrows[event.key]) return `${applicationCursor ? '\x1bO' : '\x1b['}${arrows[event.key]}`
  switch (event.key) {
    case 'Escape':
      return '\x1b'
    case 'Tab':
      return '\t'
    case 'Delete':
      return '\x1b[3~'
    case 'Home':
      return '\x1b[H'
    case 'End':
      return '\x1b[F'
    case 'PageUp':
      return '\x1b[5~'
    case 'PageDown':
      return '\x1b[6~'
  }
  return null
}

// Where two strings first differ, not splitting a character made of two UTF-16 units.
function commonPrefix(a: string, b: string): number {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (i > 0 && i < a.length && /[\uDC00-\uDFFF]/.test(a[i])) i--
  return i
}

export class TouchInput {
  // The field's text as the shell has it: what was sent so far.
  private shadow = SENTINEL
  private composing = false
  private readonly off: (() => void)[] = []

  constructor(
    private readonly field: HTMLTextAreaElement,
    private readonly on: TouchInputEvents,
  ) {
    field.value = SENTINEL
    const listen = <K extends keyof HTMLElementEventMap>(type: K, fn: (event: HTMLElementEventMap[K]) => void) => {
      field.addEventListener(type, fn as EventListener)
      this.off.push(() => field.removeEventListener(type, fn as EventListener))
    }
    listen('input', () => this.sync())
    listen('compositionstart', () => {
      this.composing = true
    })
    listen('compositionend', () => {
      this.composing = false
      this.sync()
    })
    listen('keydown', (event) => this.keydown(event))
    listen('paste', (event) => {
      event.preventDefault()
      const text = event.clipboardData?.getData('text/plain') ?? ''
      if (text) this.on.paste(text)
    })
  }

  // Sends what changed in the field since the last time, once the keyboard is no longer composing.
  sync(): void {
    const value = this.field.value
    if (this.composing) {
      this.on.composing(value.slice(commonPrefix(this.shadow, value)))
      return
    }
    this.on.composing('')
    if (value !== this.shadow) {
      const keep = commonPrefix(this.shadow, value)
      const removed = [...this.shadow.slice(keep)].length
      const added = value.slice(keep).replace(/\r?\n/g, '\r')
      this.shadow = value
      if (removed > 0) this.on.raw(DEL.repeat(removed))
      if (added) this.on.text(added)
    }
    if (!value.startsWith(SENTINEL) || value.includes('\n') || value.length > MAX_FIELD) this.reset()
    this.toEnd()
  }

  private keydown(event: KeyboardEvent): void {
    // The keyboard is composing: it edits the field, and sync sends the result once it commits.
    if (event.isComposing || event.keyCode === 229) return
    const seq = keySequence(event, this.on.applicationCursor())
    if (seq !== null) {
      event.preventDefault()
      this.on.raw(seq)
      return
    }
    // A hardware keyboard's Ctrl or Alt with a character.
    if ((event.ctrlKey || event.altKey) && !event.metaKey && event.key.length === 1) {
      event.preventDefault()
      if (event.ctrlKey) {
        const code = event.key.toUpperCase().charCodeAt(0)
        const ctrl = event.key === ' ' ? '\x00' : code >= 0x40 && code <= 0x5f ? String.fromCharCode(code & 0x1f) : event.key
        this.on.raw(event.altKey ? `\x1b${ctrl}` : ctrl)
      } else {
        this.on.raw(`\x1b${event.key}`)
      }
    }
  }

  // Starts the field over (only between words: never while composing).
  private reset(): void {
    this.field.value = SENTINEL
    this.shadow = SENTINEL
  }

  private toEnd(): void {
    const end = this.field.value.length
    if (this.field.selectionStart !== end || this.field.selectionEnd !== end) this.field.setSelectionRange(end, end)
  }

  focus(): void {
    this.field.focus({ preventScroll: true })
  }

  dispose(): void {
    for (const off of this.off) off()
  }
}
