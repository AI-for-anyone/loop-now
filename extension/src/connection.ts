// How the extension finds the Loop Now server on this computer, in order:
//  1. folder: loop-now.json in the extension's own folder, which only the development copy a Loop Now server keeps in its
//     data folder has (so a development copy always talks to its own server);
//  2. pairing: the address and key the person paired this Chrome with, using a code from Loop Now › Settings › Browser;
//  3. nativeHost: Chrome's native messaging helper the Loop Now app (or `loop-server browser-host install`) registered,
//     which is how an extension installed from the Chrome Web Store connects by itself.
// The extension talks only to Loop Now on this computer: an address that is not a loopback one is never used.

export const NATIVE_HOST = 'app.loop_now.browser'
export const PAIR_PATH = '/browser-extension/v1/pair'

export type Source = 'folder' | 'pairing' | 'nativeHost'

export interface Found {
  server: string
  key: string
  source: Source
}

interface Raw {
  server?: unknown
  key?: unknown
  error?: unknown
}

export interface Finders {
  folder(): Promise<Raw | null>
  paired(): Promise<Raw | null>
  native(): Promise<Raw | null>
}

// loopbackServer turns what the person typed (8780, 127.0.0.1:8780, http://localhost:8780/) into the server's origin,
// or null when it is not Loop Now on this computer.
export function loopbackServer(input: string): string | null {
  let s = input.trim()
  if (s === '') return null
  if (/^\d+$/.test(s)) s = `127.0.0.1:${s}`
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return null
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (host !== 'localhost' && host !== '::1' && !/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return null
  return u.origin
}

function usable(raw: Raw | null, source: Source): Found | null {
  if (!raw || typeof raw.server !== 'string' || typeof raw.key !== 'string' || raw.key === '') return null
  const server = loopbackServer(raw.server)
  return server ? { server, key: raw.key, source } : null
}

// findServer tries each way in order and returns the first that gives a loopback address and a key.
export async function findServer(f: Finders): Promise<Found | null> {
  const ways: [Source, () => Promise<Raw | null>][] = [
    ['folder', () => f.folder()],
    ['pairing', () => f.paired()],
    ['nativeHost', () => f.native()],
  ]
  for (const [source, find] of ways) {
    let raw: Raw | null = null
    try {
      raw = await find()
    } catch {
      raw = null
    }
    const found = usable(raw, source)
    if (found) return found
  }
  return null
}

// pairWith trades a pairing code for the key at server; it returns the key or throws with the server's reason.
export async function pairWith(server: string, code: string, fetchFn: typeof fetch = fetch): Promise<string> {
  const res = await fetchFn(server + PAIR_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.trim() }),
    cache: 'no-store',
  })
  let body: { key?: unknown; error?: unknown } = {}
  try {
    body = (await res.json()) as typeof body
  } catch {
    // Not Loop Now, or an older one without pairing.
  }
  if (res.ok && typeof body.key === 'string' && body.key !== '') return body.key
  throw new Error(typeof body.error === 'string' && body.error !== '' ? body.error : `HTTP ${res.status}`)
}
