import { useState, type PointerEvent, type ReactNode } from 'react'
import { ArrowDownIcon, ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, ClipboardPasteIcon } from 'lucide-react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { arrowSequence, ESC, SYMBOLS, TAB, type ArrowKey, type Modifiers } from './keys'
import type { TerminalHandle } from './TerminalView'

// The row above a phone's keyboard with the keys it lacks: Esc, Tab, sticky Ctrl and Alt (they apply to the next key typed, then let
// go), the arrows, a few symbols and Paste. Its buttons never take the focus, so the keyboard stays open.
export function KeyRow({
  handle,
  modifiers,
  onModifiers,
}: {
  handle: () => TerminalHandle | null
  modifiers: Modifiers
  onModifiers: (next: Modifiers) => void
}) {
  const copy = t.terminal.keys
  const [pasteFailed, setPasteFailed] = useState(false)

  // A key of the row: Alt held down puts ESC before it; Ctrl does nothing to these keys and stays for the next one typed.
  const send = (data: string) => {
    const term = handle()
    if (!term) return
    term.send(modifiers.alt ? `${ESC}${data}` : data)
    if (modifiers.alt) onModifiers({ ...modifiers, alt: false })
  }

  const arrow = (key: ArrowKey) => {
    const term = handle()
    if (!term) return
    term.send(arrowSequence(key, term.applicationCursor(), modifiers.alt))
    if (modifiers.alt) onModifiers({ ...modifiers, alt: false })
  }

  const paste = async () => {
    setPasteFailed(false)
    try {
      const text = await navigator.clipboard.readText()
      if (text) handle()?.paste(text)
    } catch {
      setPasteFailed(true)
    }
  }

  return (
    <div className="shrink-0 border-t border-hairline-strong bg-paper-tab">
      {pasteFailed && (
        <p role="alert" className="px-3 pt-1.5 text-[12.5px] font-medium text-red-text">
          {copy.pasteFailed}
        </p>
      )}
      <div
        role="toolbar"
        aria-label={copy.row}
        className="flex items-stretch gap-1.5 overflow-x-auto px-2 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <Key label={copy.esc} onPress={() => send(ESC)}>
          {copy.esc}
        </Key>
        <Key label={copy.tab} onPress={() => send(TAB)}>
          {copy.tab}
        </Key>
        <Key label={copy.ctrl} pressed={modifiers.ctrl} onPress={() => onModifiers({ ...modifiers, ctrl: !modifiers.ctrl })}>
          {copy.ctrl}
        </Key>
        <Key label={copy.alt} pressed={modifiers.alt} onPress={() => onModifiers({ ...modifiers, alt: !modifiers.alt })}>
          {copy.alt}
        </Key>
        <span aria-hidden="true" className="my-1 w-px shrink-0 bg-hairline-strong" />
        <Key label={copy.up} onPress={() => arrow('up')}>
          <ArrowUpIcon aria-hidden="true" className="size-4" strokeWidth={2.4} />
        </Key>
        <Key label={copy.down} onPress={() => arrow('down')}>
          <ArrowDownIcon aria-hidden="true" className="size-4" strokeWidth={2.4} />
        </Key>
        <Key label={copy.left} onPress={() => arrow('left')}>
          <ArrowLeftIcon aria-hidden="true" className="size-4" strokeWidth={2.4} />
        </Key>
        <Key label={copy.right} onPress={() => arrow('right')}>
          <ArrowRightIcon aria-hidden="true" className="size-4" strokeWidth={2.4} />
        </Key>
        <span aria-hidden="true" className="my-1 w-px shrink-0 bg-hairline-strong" />
        {SYMBOLS.map((symbol) => (
          <Key key={symbol} label={symbol} onPress={() => send(symbol)} mono>
            {symbol}
          </Key>
        ))}
        <span aria-hidden="true" className="my-1 w-px shrink-0 bg-hairline-strong" />
        <Key label={copy.paste} onPress={() => void paste()} wide>
          <ClipboardPasteIcon aria-hidden="true" className="size-4" strokeWidth={2.2} />
          <span>{copy.paste}</span>
        </Key>
      </div>
    </div>
  )
}

function Key({
  label,
  pressed,
  onPress,
  mono,
  wide,
  children,
}: {
  label: string
  pressed?: boolean
  onPress: () => void
  mono?: boolean
  wide?: boolean
  children: ReactNode
}) {
  // Pressing must not move the focus off the terminal, or the phone's keyboard closes.
  const keepFocus = (event: PointerEvent<HTMLButtonElement>) => event.preventDefault()
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      onPointerDown={keepFocus}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPress}
      className={cn(
        'inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-stamp border px-2.5 text-[13.5px] font-semibold select-none',
        'border-hairline-strong bg-surface-control text-ink shadow-print-rest transition-[transform,box-shadow] active:translate-x-px active:translate-y-px active:shadow-none',
        mono ? 'min-w-9 font-mono text-[15px]' : 'min-w-11',
        wide && 'px-3',
        pressed && 'border-ink bg-ink text-surface-canvas',
      )}
    >
      {children}
    </button>
  )
}
