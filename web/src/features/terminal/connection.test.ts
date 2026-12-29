import { describe, expect, it, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { binaryStringBytes, CLOSE_ACCESS_LOST, CLOSE_TOO_SLOW, INPUT_CHUNK, TerminalConnection, type CheckResult, type ConnectionState, type SocketLike } from './connection'

class FakeSocket implements SocketLike {
  binaryType: BinaryType = 'blob'
  readyState = 0
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  sent: (string | Uint8Array)[] = []
  closedByClient = false
  constructor(readonly url: string) {}
  send(data: string | ArrayBufferLike | ArrayBufferView) {
    this.sent.push(typeof data === 'string' ? data : new Uint8Array(data as Uint8Array))
  }
  close() {
    this.closedByClient = true
    this.readyState = 3
  }
  open() {
    this.readyState = 1
    this.onopen?.(new Event('open'))
  }
  text(message: Schemas['TerminalServerMessage']) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent)
  }
  bytes(text: string) {
    this.onmessage?.({ data: new TextEncoder().encode(text).buffer } as MessageEvent)
  }
  serverClose(code: number) {
    this.readyState = 3
    this.onclose?.({ code } as CloseEvent)
  }
}

const terminal: Schemas['Terminal'] = {
  id: '01900000-0000-7000-8000-0000000000aa', number: 1, name: null, title: null, state: 'running', createdAt: '2026-12-07T08:00:00Z',
  lastUsedAt: '2026-12-07T08:00:00Z', openedBy: { kind: 'computer', deviceId: null, deviceName: null }, agentId: null, viewers: 0, cols: 80, rows: 24,
  endedAt: null, endReason: null, exitCode: null,
}

function setup(check: () => Promise<CheckResult> = async () => 'retry') {
  const sockets: FakeSocket[] = []
  const states: ConnectionState['kind'][] = []
  const events = { attached: vi.fn(), output: vi.fn(), live: vi.fn(), size: vi.fn(), driver: vi.fn(), state: vi.fn((s: ConnectionState) => states.push(s.kind)) }
  const timers: { fn: () => void; ms: number }[] = []
  const checks = vi.fn(check)
  const conn = new TerminalConnection({
    url: 'ws://example/attach',
    events,
    check: checks,
    socket: (url) => {
      const s = new FakeSocket(url)
      sockets.push(s)
      return s
    },
    delays: [100, 200],
    setTimer: (fn, ms) => {
      timers.push({ fn, ms })
      return timers.length
    },
    clearTimer: () => undefined,
  })
  return { conn, sockets, states, events, timers, checks }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('TerminalConnection', () => {
  it('attaches, replays, goes live, follows the size and sends input and resizes', () => {
    const { conn, sockets, states, events } = setup()
    conn.start()
    const s = sockets[0]
    expect(s.binaryType).toBe('arraybuffer')
    s.open()
    s.text({ type: 'attached', terminal, truncated: true })
    s.bytes('replayed ')
    s.text({ type: 'driver', you: false })
    s.text({ type: 'live' })
    s.bytes('live')
    s.text({ type: 'size', cols: 120, rows: 40 })
    expect(events.attached).toHaveBeenCalledWith(terminal, true)
    expect(events.output.mock.calls.map(([bytes]) => new TextDecoder().decode(bytes))).toEqual(['replayed ', 'live'])
    expect(events.live).toHaveBeenCalledTimes(1)
    expect(events.size).toHaveBeenCalledWith(120, 40)
    expect(events.driver).toHaveBeenCalledWith(false)
    expect(states).toEqual(['connecting', 'live'])

    conn.sendInput('ls\r')
    conn.sendResize(100, 30)
    expect(new TextDecoder().decode(s.sent[0] as Uint8Array)).toBe('ls\r')
    expect(JSON.parse(s.sent[1] as string)).toEqual({ type: 'resize', cols: 100, rows: 30 })
  })

  it('sends a long paste in pieces the server takes', () => {
    const { conn, sockets } = setup()
    conn.start()
    sockets[0].open()
    conn.sendInput(new Uint8Array(INPUT_CHUNK * 2 + 10))
    expect(sockets[0].sent.map((part) => (part as Uint8Array).length)).toEqual([INPUT_CHUNK, INPUT_CHUNK, 10])
  })

  it('drops input while not connected', () => {
    const { conn, sockets } = setup()
    conn.start()
    conn.sendInput('lost')
    expect(sockets[0].sent).toEqual([])
  })

  it('stops for good when the terminal ended', async () => {
    const { conn, sockets, states, checks } = setup()
    conn.start()
    sockets[0].open()
    sockets[0].text({ type: 'exit', reason: 'exited', exitCode: 3 })
    sockets[0].serverClose(1000)
    await flush()
    expect(states.at(-1)).toBe('ended')
    expect(checks).not.toHaveBeenCalled()
    expect(sockets).toHaveLength(1)
  })

  it('stops when this console lost access (4003), without asking', async () => {
    const { conn, sockets, states, checks } = setup()
    conn.start()
    sockets[0].open()
    sockets[0].serverClose(CLOSE_ACCESS_LOST)
    await flush()
    expect(states.at(-1)).toBe('lost')
    expect(checks).not.toHaveBeenCalled()
    expect(sockets).toHaveLength(1)
  })

  it('attaches again at once after falling behind (4001)', () => {
    const { conn, sockets, states } = setup()
    conn.start()
    sockets[0].open()
    sockets[0].serverClose(CLOSE_TOO_SLOW)
    expect(sockets).toHaveLength(2)
    expect(states).toEqual(['connecting', 'reconnecting'])
  })

  it('after a dropped connection asks, waits a little longer each time and attaches again', async () => {
    const { conn, sockets, timers, checks } = setup()
    conn.start()
    sockets[0].serverClose(1006)
    await flush()
    expect(checks).toHaveBeenCalledTimes(1)
    expect(timers.map((t) => t.ms)).toEqual([100])
    timers[0].fn()
    expect(sockets).toHaveLength(2)
    sockets[1].serverClose(1006)
    await flush()
    sockets.length = 2
    timers[1].fn()
    sockets[2].serverClose(1006)
    await flush()
    expect(timers.map((t) => t.ms)).toEqual([100, 200, 200])
    // A connection that went live starts the waits over.
    timers[2].fn()
    sockets[3].open()
    sockets[3].text({ type: 'live' })
    sockets[3].serverClose(1001)
    await flush()
    expect(timers.at(-1)?.ms).toBe(100)
  })

  it('stops when the check says it may not attach, or the terminal is gone', async () => {
    const refused = setup(async () => 'refused')
    refused.conn.start()
    refused.sockets[0].serverClose(1006)
    await flush()
    expect(refused.states.at(-1)).toBe('refused')
    expect(refused.timers).toEqual([])

    const gone = setup(async () => 'gone')
    gone.conn.start()
    gone.sockets[0].serverClose(1000)
    await flush()
    expect(gone.states.at(-1)).toBe('gone')
  })

  it('closes its socket and attaches no more once disposed', async () => {
    const { conn, sockets, checks } = setup()
    conn.start()
    sockets[0].open()
    conn.dispose()
    expect(sockets[0].closedByClient).toBe(true)
    sockets[0].serverClose(1006)
    await flush()
    expect(checks).not.toHaveBeenCalled()
  })

  it('turns xterm binary strings into bytes', () => {
    expect([...binaryStringBytes('\x1b[M\xff')]).toEqual([0x1b, 0x5b, 0x4d, 0xff])
  })
})
