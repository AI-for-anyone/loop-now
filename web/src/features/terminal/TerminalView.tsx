import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import type { Schemas } from '@/api/client'
import { terminalAttachUrl } from '@/api/terminal'
import { copyText } from '@/lib/clipboard'
import { useSkin } from '@/theme/store'
import { holdAnswers, ReplayGate } from './answers'
import { binaryStringBytes, TerminalConnection, type CheckResult, type ConnectionState } from './connection'
import { applyModifiers, type Modifiers } from './keys'
import { terminalFont, terminalTheme } from './palette'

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
  fontSize,
  modifiers,
  onModifiersUsed,
  onStatus,
  check,
  handleRef,
}: {
  terminal: Schemas['Terminal']
  active: boolean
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
  const skin = useSkin()
  // Read by the long-lived handlers without re-creating the terminal.
  const latest = useRef({ modifiers, onModifiersUsed, onStatus, check, active })
  useLayoutEffect(() => {
    latest.current = { modifiers, onModifiersUsed, onStatus, check, active }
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
      termRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  useImperativeHandle(
    handleRef,
    () => ({
      send: (data) => {
        connRef.current?.sendInput(data)
        termRef.current?.focus()
      },
      paste: (text) => {
        termRef.current?.paste(text)
        termRef.current?.focus()
      },
      focus: () => termRef.current?.focus(),
      applicationCursor: () => termRef.current?.modes.applicationCursorKeysMode ?? false,
    }),
    [],
  )

  return <div ref={hostRef} data-terminal-screen className="h-full w-full overflow-hidden" />
}
