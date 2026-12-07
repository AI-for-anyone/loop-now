import type { Schemas } from '@/api/client'

// One attached connection to a terminal (GET /terminals/{id}/attach): binary messages are output, text messages are JSON
// (TerminalServerMessage); input goes out as binary, a resize as text. When the connection drops it attaches again by itself, and the
// server replays the recent output; it stops for good when the terminal ended, when this console lost access (4003), or when a check
// says it may not attach (refused) or the terminal is gone.

export type EndReason = Schemas['TerminalEndReason']

export type ConnectionState =
  | { kind: 'connecting' }
  | { kind: 'live' }
  | { kind: 'reconnecting' }
  | { kind: 'ended'; reason: EndReason; exitCode: number | null }
  | { kind: 'lost' }
  | { kind: 'refused' }
  | { kind: 'gone' }

export type ConnectionEvents = {
  // A (re)attach: the terminal as it is; the recent output follows (reset the screen first and size it to the terminal).
  attached: (terminal: Schemas['Terminal'], truncated: boolean) => void
  output: (bytes: Uint8Array) => void
  // The recent output was sent; live output follows.
  live: () => void
  size: (cols: number, rows: number) => void
  // Whether the terminal follows this connection now (it typed or resized last): only then its screen answers the program.
  driver: (you: boolean) => void
  state: (state: ConnectionState) => void
}

// What a check says when the connection could not be made or dropped: try again, this console may not attach, or the terminal is gone.
export type CheckResult = 'retry' | 'refused' | 'gone'

// The part of WebSocket used here, so tests can pass a fake.
export type SocketLike = {
  binaryType: BinaryType
  readyState: number
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  onerror: ((event: Event) => void) | null
  send: (data: string | ArrayBufferLike | ArrayBufferView) => void
  close: (code?: number, reason?: string) => void
}

export type SocketFactory = (url: string) => SocketLike

const OPEN = 1

// Close codes of the server (see the attachTerminal operation).
export const CLOSE_ENDED = 1000
export const CLOSE_TOO_SLOW = 4001
export const CLOSE_ACCESS_LOST = 4003

// The server takes at most 1 MiB per message; large pastes go out in smaller pieces.
export const INPUT_CHUNK = 256 * 1024

const DEFAULT_DELAYS = [500, 1000, 2000, 5000, 10_000]

type Options = {
  url: string
  events: ConnectionEvents
  // Asked after a connection failed or dropped unexpectedly.
  check: () => Promise<CheckResult>
  socket?: SocketFactory
  // Waits before attaching again (the last one repeats).
  delays?: number[]
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
}

const encoder = new TextEncoder()

export class TerminalConnection {
  private socket: SocketLike | null = null
  private disposed = false
  private stopped = false
  private attempt = 0
  private timer: unknown = null
  private ended = false
  private readonly o: Required<Omit<Options, 'socket'>> & { socket: SocketFactory }

  constructor(o: Options) {
    this.o = {
      delays: DEFAULT_DELAYS,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
      socket: (url) => new WebSocket(url) as unknown as SocketLike,
      ...o,
    }
  }

  start(): void {
    this.connect('connecting')
  }

  private connect(state: 'connecting' | 'reconnecting'): void {
    if (this.disposed || this.stopped) return
    this.o.events.state({ kind: state })
    let socket: SocketLike
    try {
      socket = this.o.socket(this.o.url)
    } catch {
      void this.afterDrop()
      return
    }
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    socket.onopen = () => undefined
    socket.onmessage = (event) => this.message(event.data)
    socket.onerror = () => undefined
    socket.onclose = (event) => {
      if (this.socket !== socket) return
      this.socket = null
      if (this.disposed) return
      if (this.ended) {
        this.stopped = true
        return
      }
      if (event.code === CLOSE_ACCESS_LOST) {
        this.stop({ kind: 'lost' })
        return
      }
      if (event.code === CLOSE_TOO_SLOW) {
        // It fell behind the output: attach again at once and catch up from the recent output.
        this.attempt = 0
        this.connect('reconnecting')
        return
      }
      void this.afterDrop()
    }
  }

  private message(data: unknown): void {
    if (typeof data !== 'string') {
      // An ArrayBuffer (binaryType arraybuffer); checked by shape, so one from another realm counts too.
      if (data && typeof (data as ArrayBuffer).byteLength === 'number') this.o.events.output(new Uint8Array(data as ArrayBuffer))
      return
    }
    let m: Schemas['TerminalServerMessage']
    try {
      m = JSON.parse(data) as Schemas['TerminalServerMessage']
    } catch {
      return
    }
    switch (m.type) {
      case 'attached':
        this.o.events.attached(m.terminal, m.truncated)
        break
      case 'live':
        this.attempt = 0
        this.o.events.live()
        this.o.events.state({ kind: 'live' })
        break
      case 'size':
        this.o.events.size(m.cols, m.rows)
        break
      case 'driver':
        this.o.events.driver(m.you)
        break
      case 'exit':
        this.ended = true
        this.stop({ kind: 'ended', reason: m.reason, exitCode: m.exitCode })
        break
    }
  }

  // The connection failed or dropped: ask whether to try again, and wait a little longer each time.
  private async afterDrop(): Promise<void> {
    let result: CheckResult
    try {
      result = await this.o.check()
    } catch {
      result = 'retry'
    }
    if (this.disposed || this.stopped) return
    if (result === 'refused') return this.stop({ kind: 'refused' })
    if (result === 'gone') return this.stop({ kind: 'gone' })
    const delays = this.o.delays
    const wait = delays[Math.min(this.attempt, delays.length - 1)]
    this.attempt++
    this.o.events.state({ kind: 'reconnecting' })
    this.timer = this.o.setTimer(() => {
      this.timer = null
      this.connect('reconnecting')
    }, wait)
  }

  private stop(state: ConnectionState): void {
    this.stopped = true
    this.o.events.state(state)
    this.closeSocket()
  }

  private closeSocket(): void {
    const socket = this.socket
    this.socket = null
    if (socket && socket.readyState <= OPEN) socket.close()
  }

  // Attaches again right away (for example when the page becomes visible again while waiting to retry).
  retryNow(): void {
    if (this.disposed || this.stopped || this.socket || this.timer === null) return
    this.o.clearTimer(this.timer)
    this.timer = null
    this.connect('reconnecting')
  }

  // Sends what was typed or pasted; dropped while not connected.
  sendInput(data: string | Uint8Array): void {
    const socket = this.socket
    if (!socket || socket.readyState !== OPEN) return
    const bytes = typeof data === 'string' ? encoder.encode(data) : data
    for (let i = 0; i < bytes.length; i += INPUT_CHUNK) socket.send(bytes.subarray(i, i + INPUT_CHUNK))
  }

  sendResize(cols: number, rows: number): void {
    const socket = this.socket
    if (!socket || socket.readyState !== OPEN) return
    socket.send(JSON.stringify({ type: 'resize', cols, rows }))
  }

  get connected(): boolean {
    return this.socket?.readyState === OPEN
  }

  dispose(): void {
    this.disposed = true
    if (this.timer !== null) this.o.clearTimer(this.timer)
    this.timer = null
    this.closeSocket()
  }
}

// xterm's onBinary gives a string whose characters are byte values.
export function binaryStringBytes(data: string): Uint8Array {
  const out = new Uint8Array(data.length)
  for (let i = 0; i < data.length; i++) out[i] = data.charCodeAt(i) & 0xff
  return out
}
