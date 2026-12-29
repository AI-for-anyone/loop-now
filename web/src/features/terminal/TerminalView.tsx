import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import type { Schemas } from '@/api/client'
import { terminalAttachUrl } from '@/api/terminal'
import { copyText } from '@/lib/clipboard'
import { t } from '@/i18n'
import { useSkin } from '@/theme/store'
import { holdAnswers, ReplayGate } from './answers'
import { binaryStringBytes, TerminalConnection, type CheckResult, type ConnectionState } from './connection'
import { applyModifiers, type Modifiers } from './keys'
import { terminalFont, terminalTheme } from './palette'
import { TouchInput } from './touch-input'

// What the page around a terminal can do with it: the phone key row sends keys and pastes, the font buttons focus it again.
export type TerminalHandle = {
  send: (data: string) => void
  paste: (text: string) => void
  focus: () => void
  // Whether the program asked for application cursor keys (the arrows of the key row follow it).
  applicationCursor: () => boolean
}

// What the page shows around the screen: the connection, the size the server holds, and how many consoles are attached.
export type TerminalStatus = {
  connection: ConnectionState
  // The terminal's size differs from what fits here: another console typed or resized last.
  sizedElsewhere: boolean
  truncated: boolean
  viewers: number
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

export function TerminalView({
  terminal,
  active,
  takesFocus,
  touch = false,
  fontSize,
  modifiers,
  onModifiersUsed,
  onStatus,
  check,
  handleRef,
}: {
  terminal: Schemas['Terminal']
  active: boolean
  // Asked each time this terminal becomes the active one: whether the cursor goes to it.
  takesFocus: () => boolean
  // A touch screen: typing comes from the page's own field (touch-input.ts), not xterm's.
  touch?: boolean
  fontSize: number
  modifiers: Modifiers
  onModifiersUsed: () => void
  onStatus: (status: TerminalStatus) => void
  check: () => Promise<CheckResult>
  handleRef?: Ref<TerminalHandle>
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const connRef = useRef<TerminalConnection | null>(null)
  const gateRef = useRef<ReplayGate | null>(null)
  const touchRef = useRef<TouchInput | null>(null)
  const skin = useSkin()
  // Read by the long-lived handlers without re-creating the terminal.
  const latest = useRef({ modifiers, onModifiersUsed, onStatus, check, active, takesFocus })
  useLayoutEffect(() => {
    latest.current = { modifiers, onModifiersUsed, onStatus, check, active, takesFocus }
  })
  const status = useRef<TerminalStatus>({ connection: { kind: 'connecting' }, sizedElsewhere: false, truncated: false, viewers: terminal.viewers })

  const report = (patch: Partial<TerminalStatus>) => {
    status.current = { ...status.current, ...patch }
    latest.current.onStatus(status.current)
  }

  // The size that fits the screen here; sent to the server, which sizes the terminal for whoever typed or resized last.
  const fitAndSend = () => {
    const term = termRef.current
    const fit = fitRef.current
    const host = hostRef.current
    if (!term || !fit || !host || host.clientWidth === 0 || host.clientHeight === 0) return
    const dims = fit.proposeDimensions()
    if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows) || dims.cols < 2 || dims.rows < 1) return
    const cols = Math.min(1000, dims.cols)
    const rows = Math.min(1000, dims.rows)
    if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows)
    connRef.current?.sendResize(cols, rows)
    report({ sizedElsewhere: false })
  }

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const term = new Terminal({
      fontSize,
      fontFamily: terminalFont(),
      theme: terminalTheme(skin),
      cursorBlink: true,
      macOptionIsMeta: true,
      scrollback: 5000,
      allowTransparency: false,
      rightClickSelectsWord: isMac,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new WebLinksAddon((event, uri) => {
      event.preventDefault()
      window.open(uri, '_blank', 'noopener,noreferrer')
    }))
    term.open(host)
    termRef.current = term
    fitRef.current = fit

    const fitted = () => {
      const dims = fit.proposeDimensions()
      return dims && Number.isFinite(dims.cols) ? { cols: dims.cols, rows: dims.rows } : null
    }

    // The replay's old questions must not be answered into the shell, and while another console typed or resized last,
    // that one answers the program, not this one (see answers.ts).
    const gate = new ReplayGate()
    gateRef.current = gate
    // Told by the server (driver messages); answering until told otherwise.
    let driver = true
    const answers = holdAnswers(term, () => !gate.passes || !driver)

    const conn = new TerminalConnection({
      url: terminalAttachUrl(terminal.id),
      check: () => latest.current.check(),
      events: {
        attached: (info, truncated) => {
          // A fresh screen at the terminal's own size, so the recent output lands as it was written.
          gate.shut()
          term.reset()
          term.resize(Math.max(2, info.cols), Math.max(1, info.rows))
          term.options.disableStdin = false
          report({ truncated, viewers: info.viewers + 1 })
        },
        output: (bytes) => term.write(bytes),
        live: () => {
          // Once the screen has parsed the whole replay it may answer and type again; then it takes its own size.
          gate.openAfter(
            (done) => term.write('', done),
            () => {
              if (latest.current.active) fitAndSend()
            },
          )
        },
        driver: (you) => {
          driver = you
        },
        size: (cols, rows) => {
          if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows)
          const here = fitted()
          report({ sizedElsewhere: here !== null && (here.cols !== cols || here.rows !== rows) })
        },
        state: (state) => {
          if (state.kind === 'ended' || state.kind === 'lost' || state.kind === 'refused' || state.kind === 'gone') {
            term.options.disableStdin = true
            term.options.cursorBlink = false
          }
          report({ connection: state })
        },
      },
    })
    connRef.current = conn

    term.onData((data) => {
      if (!gate.passes) return
      const mods = latest.current.modifiers
      const applied = applyModifiers(data, mods)
      if (applied.used) latest.current.onModifiersUsed()
      conn.sendInput(applied.data)
    })
    term.onBinary((data) => {
      if (gate.passes) conn.sendInput(binaryStringBytes(data))
    })
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      // Elsewhere than macOS, Ctrl-C and Ctrl-V belong to the shell: copy and paste are Ctrl-Shift-C and Ctrl-Shift-V, as in terminals there.
      if (!isMac && event.ctrlKey && event.shiftKey && (event.key === 'C' || event.key === 'c')) {
        if (term.hasSelection()) void copyText(term.getSelection())
        return false
      }
      if (!isMac && event.ctrlKey && event.shiftKey && (event.key === 'V' || event.key === 'v')) {
        void navigator.clipboard?.readText().then((text) => text && term.paste(text))
        return false
      }
      // ⌘K clears what scrolled away, as in Terminal.app.
      if (isMac && event.metaKey && !event.shiftKey && !event.altKey && (event.key === 'k' || event.key === 'K')) {
        term.clear()
        return false
      }
      return true
    })

    const observer = new ResizeObserver(() => {
      if (latest.current.active) fitAndSend()
    })
    observer.observe(host)
    // Fonts measure differently once loaded.
    void document.fonts?.ready.then(() => {
      if (termRef.current === term && latest.current.active) fitAndSend()
    })
    conn.start()
    const visible = () => {
      if (document.visibilityState === 'visible') conn.retryNow()
    }
    document.addEventListener('visibilitychange', visible)

    return () => {
      document.removeEventListener('visibilitychange', visible)
      observer.disconnect()
      conn.dispose()
      answers.dispose()
      term.dispose()
      termRef.current = null
      fitRef.current = null
      connRef.current = null
    }
    // The terminal and its connection live as long as the tab; size, skin and focus follow below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminal.id])

  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.fontSize = fontSize
    if (active) fitAndSend()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontSize])

  useEffect(() => {
    const term = termRef.current
    if (term) term.options.theme = terminalTheme(skin)
  }, [skin])

  useEffect(() => {
    if (!active) return
    const frame = requestAnimationFrame(() => {
      fitAndSend()
      if (latest.current.takesFocus()) termRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  // On touch screens the keyboard types into a field of the page's own; a tap on the screen (which focuses xterm's
  // field) hands the focus over to it, so the keyboard comes up for that field.
  useEffect(() => {
    const term = termRef.current
    const host = hostRef.current
    if (!touch || !term || !host) return
    const field = document.createElement('textarea')
    field.setAttribute('autocapitalize', 'off')
    field.setAttribute('autocomplete', 'off')
    field.setAttribute('autocorrect', 'off')
    field.setAttribute('enterkeyhint', 'enter')
    field.setAttribute('aria-label', t.terminal.keys.input)
    field.spellcheck = false
    field.dataset.terminalInput = ''
    // Invisible and out of the way of taps, but focusable; 16px keeps iOS from zooming in.
    field.className =
      'pointer-events-none absolute top-0 left-0 h-6 w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-[16px] text-transparent caret-transparent opacity-0 outline-none'
    host.append(field)
    // What the keyboard is still composing (Pinyin letters before a character is picked) shows at the cursor, as xterm
    // shows it on a desktop; it reaches the shell only once committed.
    const preview = document.createElement('div')
    preview.className = 'composition-view'
    preview.dataset.terminalComposing = ''
    const screen = term.element?.querySelector<HTMLElement>('.xterm-screen') ?? null
    screen?.append(preview)
    const showComposing = (text: string) => {
      preview.textContent = text
      preview.classList.toggle('active', text !== '')
      if (!text || !screen) return
      const cellWidth = screen.clientWidth / term.cols
      const cellHeight = screen.clientHeight / term.rows
      const buffer = term.buffer.active
      const row = Math.min(term.rows - 1, Math.max(0, buffer.cursorY + buffer.baseY - buffer.viewportY))
      preview.style.fontFamily = term.options.fontFamily ?? ''
      preview.style.fontSize = `${term.options.fontSize}px`
      preview.style.lineHeight = `${cellHeight}px`
      preview.style.top = `${row * cellHeight}px`
      preview.style.color = term.options.theme?.foreground ?? ''
      preview.style.background = term.options.theme?.background ?? ''
      preview.style.textDecoration = 'underline'
      preview.style.left = `${Math.max(0, Math.min(buffer.cursorX * cellWidth, screen.clientWidth - preview.offsetWidth))}px`
    }
    const input = new TouchInput(field, {
      text: (data) => {
        if (!gateRef.current?.passes) return
        const applied = applyModifiers(data, latest.current.modifiers)
        if (applied.used) latest.current.onModifiersUsed()
        connRef.current?.sendInput(applied.data)
      },
      raw: (data) => {
        if (gateRef.current?.passes) connRef.current?.sendInput(data)
      },
      paste: (text) => term.paste(text),
      applicationCursor: () => term.modes.applicationCursorKeysMode,
      composing: showComposing,
    })
    touchRef.current = input
    // xterm draws a hollow cursor when its own field is not focused; ours is, so keep the cursor solid.
    term.options.cursorInactiveStyle = 'block'
    const handOver = () => input.focus()
    const xtermField = term.textarea
    xtermField?.addEventListener('focus', handOver)
    return () => {
      xtermField?.removeEventListener('focus', handOver)
      input.dispose()
      field.remove()
      preview.remove()
      touchRef.current = null
    }
  }, [touch, terminal.id])

  // Focus goes to the field the keyboard types into.
  const focusInput = () => {
    if (touchRef.current) touchRef.current.focus()
    else termRef.current?.focus()
  }

  useImperativeHandle(
    handleRef,
    () => ({
      send: (data) => {
        connRef.current?.sendInput(data)
        focusInput()
      },
      paste: (text) => {
        termRef.current?.paste(text)
        focusInput()
      },
      focus: focusInput,
      applicationCursor: () => termRef.current?.modes.applicationCursorKeysMode ?? false,
    }),
    [],
  )

  return <div ref={hostRef} data-terminal-screen className="relative h-full w-full overflow-hidden" />
}
