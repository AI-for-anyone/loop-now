import { streamKey, type StreamRequest } from './protocol'

// How the hub gets the events of its streams: the layer that decides which connections to open. All streams of one server go over
// one GET /events connection (MultiplexedTransport); the hub (who gets which events) doesn't know about connections.

export interface StreamSink {
  // The stream starts without a position on the next connection: its first event will be a snapshot.
  restart(): void
  event(type: string, id: string, data: string): void
  state(state: 'connecting' | 'open' | 'reconnecting'): void
  // The stream was closed for good (the connection was, or the server reported a stream.error for it); nothing more comes until
  // retry().
  closed(): void
}

export interface StreamTransport {
  open(request: StreamRequest, sink: StreamSink): void
  // Take a stream closed for good back, after its backoff; it starts with a snapshot.
  retry(key: string): void
  close(key: string): void
  // A fresh snapshot of a stream, without touching the connection that carries it: for a tab that joins it late when no snapshot is
  // kept. Returns a function that stops waiting for it.
  snapshot(request: StreamRequest, onSnapshot: (id: string, data: string) => void): () => void
}

// How long a change of the set of streams waits for more changes (a tab moving from one Agent to another unsubscribes and
// subscribes): one reconnect for all of them.
export const SET_CHANGE_MS = 100
// The most streams GET /events carries; more wait until some leave.
export const MAX_STREAMS = 64

const CLOSED = 2

interface Multiplexed {
  stream: string
  id: string
  event: string
  data: unknown
}

interface Entry {
  request: StreamRequest
  sink: StreamSink
  // active: wanted on the connection; closed: closed for good, until retry() (then active again after its backoff).
  status: 'active' | 'closed'
  // The stream's own id of the last event received: where it resumes; null when it starts with a snapshot.
  position: string | null
  reported: 'connecting' | 'open' | 'reconnecting' | null
  // Whether a new connection for it is a reconnect: it has been open, or a connection for it failed, before. Until then it is
  // connecting, however often the set of streams changes while the server hasn't answered yet.
  reconnects: boolean
  retries: number
  timer: ReturnType<typeof setTimeout> | null
}

interface Connection {
  endpoint: string
  entries: Map<string, Entry>
  source: EventSource | null
  // The streams the current connection carries, each with the entry it was asked for: a stream left and asked for again since then
  // has a new entry, which the connection doesn't carry yet (it joins with the next set change and starts with a snapshot).
  carried: Map<string, Entry>
  change: ReturnType<typeof setTimeout> | null
}

// One GET /events connection per server for every stream the hub wants. A change of the set closes it and opens a new one with
// the new list and each stream's position as the cursor: streams in both sets go on where they were, new ones start with their
// snapshot, and the subscribers of the streams that go on see nothing of the swap. The browser's own reconnect resumes every stream
// (the SSE id is the combined cursor). A stream.error closes that stream alone; the connection closing for good closes all of them.
// An event of a stream means its connection is open, so it reports open too (once: states are reported when they change).
export class MultiplexedTransport implements StreamTransport {
  private connections = new Map<string, Connection>()

  constructor(private create: (url: string) => EventSource = (url) => new EventSource(url)) {}

  open(request: StreamRequest, sink: StreamSink) {
    let connection = this.connections.get(request.endpoint)
    if (!connection) {
      connection = { endpoint: request.endpoint, entries: new Map(), source: null, carried: new Map(), change: null }
      this.connections.set(request.endpoint, connection)
    }
    connection.entries.set(request.stream, { request, sink, status: 'active', position: null, reported: null, reconnects: false, retries: 0, timer: null })
    this.schedule(connection)
  }

  retry(key: string) {
    const found = this.find(key)
    if (!found) return
    const { connection, entry } = found
    if (entry.status !== 'closed' || entry.timer !== null) return
    const delay = Math.min(entry.request.retryMaxMs, entry.request.retryMinMs * 2 ** entry.retries)
    entry.retries += 1
    entry.timer = setTimeout(() => {
      entry.timer = null
      entry.status = 'active'
      entry.position = null
      this.schedule(connection)
    }, delay)
  }

  close(key: string) {
    const found = this.find(key)
    if (!found) return
    const { connection, entry } = found
    if (entry.timer !== null) clearTimeout(entry.timer)
    connection.entries.delete(entry.request.stream)
    if (connection.entries.size > 0) {
      this.schedule(connection)
      return
    }
    if (connection.change !== null) clearTimeout(connection.change)
    connection.source?.close()
    this.connections.delete(connection.endpoint)
  }

  snapshot(request: StreamRequest, onSnapshot: (id: string, data: string) => void): () => void {
    let source: EventSource | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let attempts = 0
    const stop = () => {
      if (timer !== null) clearTimeout(timer)
      timer = null
      source?.close()
      source = null
    }
    const again = () => {
      stop()
      timer = setTimeout(start, Math.min(request.retryMaxMs, request.retryMinMs * 2 ** attempts++))
    }
    const start = () => {
      timer = null
      const es = this.create(this.url(request.endpoint, [request.stream], ''))
      source = es
      es.addEventListener('event', (message) => {
        const event = parse((message as MessageEvent<string>).data)
        if (source !== es || !event || event.stream !== request.stream || event.event !== 'snapshot') return
        stop()
        onSnapshot(event.id, JSON.stringify(event.data))
      })
      es.addEventListener('stream.error', () => {
        if (source === es) again()
      })
      es.onerror = () => {
        if (source === es && es.readyState === CLOSED) again()
      }
    }
    start()
    return stop
  }

  private find(key: string) {
    for (const connection of this.connections.values()) {
      for (const entry of connection.entries.values()) if (streamKey(entry.request) === key) return { connection, entry }
    }
    return null
  }

  private schedule(connection: Connection) {
    if (connection.change !== null) return
    connection.change = setTimeout(() => {
      connection.change = null
      this.connect(connection)
    }, SET_CHANGE_MS)
  }

  private report(entry: Entry, state: 'connecting' | 'open' | 'reconnecting') {
    if (state !== 'connecting') entry.reconnects = true
    if (entry.reported === state) return
    entry.reported = state
    entry.sink.state(state)
  }

  private url(endpoint: string, streams: readonly string[], cursor: string) {
    const url = new URL(endpoint)
    for (const stream of streams) url.searchParams.append('stream', stream)
    if (cursor) url.searchParams.set('cursor', cursor)
    return url.href
  }

  // The entry the current connection carries for a stream, while it is still the one wanted for it.
  private carriedEntry(connection: Connection, stream: string) {
    const entry = connection.carried.get(stream)
    return entry !== undefined && connection.entries.get(stream) === entry ? entry : undefined
  }

  private connect(connection: Connection) {
    if (this.connections.get(connection.endpoint) !== connection) return
    const wanted = [...connection.entries.values()].filter((entry) => entry.status === 'active').slice(0, MAX_STREAMS)
    const names = wanted.map((entry) => entry.request.stream)
    // The same entries, not only the same names: a stream left and asked for again within one set change is new to the connection.
    const same = connection.source !== null && wanted.length === connection.carried.size && wanted.every((entry) => connection.carried.get(entry.request.stream) === entry)
    if (same) return
    connection.source?.close()
    connection.source = null
    const before = connection.carried
    connection.carried = new Map(wanted.map((entry) => [entry.request.stream, entry]))
    if (wanted.length === 0) return
    const cursor = wanted.flatMap((entry) => (entry.position === null ? [] : [`${entry.request.stream}=${entry.position}`])).join(';')
    for (const entry of wanted) {
      if (entry.position === null) entry.sink.restart()
      // A stream that goes on over the new connection keeps its state; one that joins it is connecting.
      if (before.get(entry.request.stream) !== entry || entry.reported !== 'open') this.report(entry, entry.reconnects ? 'reconnecting' : 'connecting')
    }
    const es = this.create(this.url(connection.endpoint, names, cursor))
    connection.source = es
    const carriedEntries = () => [...connection.carried.keys()].flatMap((name) => this.carriedEntry(connection, name) ?? [])
    es.onopen = () => {
      if (connection.source !== es) return
      for (const entry of carriedEntries()) this.report(entry, 'open')
    }
    es.onerror = () => {
      if (connection.source !== es) return
      if (es.readyState !== CLOSED) {
        for (const entry of carriedEntries()) this.report(entry, 'reconnecting')
        return
      }
      es.close()
      connection.source = null
      const closed = carriedEntries()
      connection.carried = new Map()
      for (const entry of closed) this.closeEntry(entry)
    }
    es.addEventListener('event', (message) => {
      if (connection.source !== es) return
      const event = parse((message as MessageEvent<string>).data)
      const entry = event ? this.carriedEntry(connection, event.stream) : undefined
      if (!event || !entry || entry.status !== 'active') return
      entry.position = event.id
      entry.retries = 0
      this.report(entry, 'open')
      if (entry.request.names.includes(event.event)) entry.sink.event(event.event, event.id, JSON.stringify(event.data))
    })
    es.addEventListener('stream.error', (message) => {
      if (connection.source !== es) return
      const stream = (parseObject((message as MessageEvent<string>).data) as { stream?: unknown } | null)?.stream
      const entry = typeof stream === 'string' ? this.carriedEntry(connection, stream) : undefined
      if (!entry) return
      // The server no longer follows it on this connection.
      connection.carried.delete(entry.request.stream)
      this.closeEntry(entry)
    })
  }

  private closeEntry(entry: Entry) {
    entry.status = 'closed'
    entry.position = null
    entry.reported = 'reconnecting'
    entry.reconnects = true
    entry.sink.closed()
  }
}

function parseObject(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function parse(text: string): Multiplexed | null {
  const value = parseObject(text) as Partial<Multiplexed> | null
  if (!value || typeof value.stream !== 'string' || typeof value.id !== 'string' || typeof value.event !== 'string') return null
  return value as Multiplexed
}
