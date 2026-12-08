// The demo's live events: what the server's GET /events would send, made in the page. Every stream keeps its own
// sequence for event ids; a FakeEventSource opened on GET /events gets each requested stream's snapshot first, then its
// events as they happen, in the multiplexed form (an "event" message carrying {stream, id, event, data}).

type Listener = (stream: string, id: string, event: string, data: unknown) => void

const counters = new Map<string, number>()
const listeners = new Set<Listener>()
const opened = Date.now()

// Ids in the server's form, <milliseconds>-<sequence> (the console compares them that way: api/event-ids.ts).
function nextId(stream: string): string {
  const next = (counters.get(stream) ?? 0) + 1
  counters.set(stream, next)
  return `${opened}-${next}`
}

// Send an event on a stream to every open connection that carries it.
export function publish(stream: string, event: string, data: unknown) {
  const id = nextId(stream)
  for (const listener of [...listeners]) listener(stream, id, event, data)
}

export type SnapshotSource = (stream: string) => unknown

const CONNECTING = 0
const OPEN = 1
const CLOSED = 2

// Takes the place of window.EventSource in the demo. Only GET /events under the API base is answered; any other address
// fails at once, as a connection that cannot be made.
export function fakeEventSourceClass(apiEvents: () => string, snapshot: SnapshotSource) {
  return class FakeEventSource extends EventTarget {
    static readonly CONNECTING = CONNECTING
    static readonly OPEN = OPEN
    static readonly CLOSED = CLOSED
    readonly CONNECTING = CONNECTING
    readonly OPEN = OPEN
    readonly CLOSED = CLOSED
    readonly url: string
    readonly withCredentials = false
    readyState: number = CONNECTING
    onopen: ((event: Event) => void) | null = null
    onmessage: ((event: MessageEvent) => void) | null = null
    onerror: ((event: Event) => void) | null = null
    private listener: Listener | null = null

    constructor(url: string | URL) {
      super()
      this.url = String(url)
      const target = new URL(this.url, window.location.href)
      const endpoint = new URL(apiEvents(), window.location.href)
      setTimeout(() => {
        if (this.readyState === CLOSED) return
        if (target.origin !== endpoint.origin || target.pathname !== endpoint.pathname) {
          this.readyState = CLOSED
          this.fire(new Event('error'))
          return
        }
        const streams = new Set(target.searchParams.getAll('stream'))
        this.readyState = OPEN
        this.fire(new Event('open'))
        for (const stream of streams) this.send(stream, nextId(stream), 'snapshot', snapshot(stream))
        this.listener = (stream, id, event, data) => {
          if (streams.has(stream)) this.send(stream, id, event, data)
        }
        listeners.add(this.listener)
      }, 0)
    }

    close() {
      this.readyState = CLOSED
      if (this.listener) listeners.delete(this.listener)
      this.listener = null
    }

    private send(stream: string, id: string, event: string, data: unknown) {
      if (this.readyState !== OPEN) return
      this.fire(new MessageEvent('event', { data: JSON.stringify({ stream, id, event, data }), lastEventId: id }))
    }

    private fire(event: Event) {
      this.dispatchEvent(event)
      if (event.type === 'open') this.onopen?.(event)
      else if (event.type === 'error') this.onerror?.(event)
      else if (event.type === 'message') this.onmessage?.(event as MessageEvent)
    }
  }
}
