import { config } from '@/config'
import { handle, snapshot } from './api'
import { fakeEventSourceClass } from './bus'

// Puts the demo in place before the console starts (main.tsx imports this first):
// - fetch: a request under the API base is answered by api.ts in the page; a request to another origin is refused as a
//   network failure; the page's own files load as usual.
// - EventSource: the live events come from bus.ts; nothing else can be opened.
// - WebSocket: refused (the terminal, the only user, is off).
// - SharedWorker: removed, so the console keeps its one event connection inside the page, where the fake EventSource is.
export function installDemo(target: typeof globalThis = globalThis) {
  const apiBase = new URL(config.apiBase, target.location.href).href.replace(/\/+$/, '')
  const origin = target.location.origin
  const realFetch = target.fetch.bind(target)

  target.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (request.url === apiBase || request.url.startsWith(`${apiBase}/`) || request.url.startsWith(`${apiBase}?`)) {
      const text = request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text()
      let body: unknown = null
      if (text) {
        try {
          body = JSON.parse(text)
        } catch {
          body = text
        }
      }
      const path = url.pathname.slice(new URL(apiBase).pathname.length) || '/'
      // An answer comes a moment later, as from a server, so the console's loading states behave as usual.
      await new Promise((resolve) => setTimeout(resolve, 60))
      return handle(request.method, path, url.searchParams, body)
    }
    if (url.origin !== origin) throw new TypeError('Failed to fetch: the demo makes no requests to other sites')
    return realFetch(request)
  }

  target.EventSource = fakeEventSourceClass(() => `${apiBase}/events`, snapshot) as unknown as typeof EventSource

  target.WebSocket = class {
    constructor() {
      throw new DOMException('The demo opens no connections', 'SecurityError')
    }
  } as unknown as typeof WebSocket

  Object.defineProperty(target, 'SharedWorker', { value: undefined, configurable: true, writable: true })
}
