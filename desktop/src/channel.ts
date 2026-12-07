import type { Duplex } from 'node:stream'

// The desktop app's channel to the server it starts (see internal/server/confirmation in the server): a socket the server inherits as file
// descriptor 3, which no other process can open. One JSON object per line each way; the server answers each request with the same id.
// Through it the app asks for the person's confirmation of a change once they passed the system's prompt.
export const channelFd = 3
export const channelEnv = 'LOOP_NOW_DESKTOP_CHANNEL'

const timeoutMs = 10_000

type Pending = { resolve: (value: Record<string, unknown>) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }

export class DesktopChannel {
  private next = 1
  private buffer = ''
  private closed = false
  private readonly pending = new Map<number, Pending>()

  constructor(private readonly socket: Duplex) {
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => this.read(chunk))
    const end = () => this.close()
    socket.on('close', end)
    socket.on('end', end)
    socket.on('error', end)
  }

  private read(chunk: string): void {
    this.buffer += chunk
    for (let i = this.buffer.indexOf('\n'); i >= 0; i = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, i)
      this.buffer = this.buffer.slice(i + 1)
      let message: unknown
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (!message || typeof message !== 'object') continue
      const id = (message as { id?: unknown }).id
      const p = typeof id === 'number' ? this.pending.get(id) : undefined
      if (!p) continue
      this.pending.delete(id as number)
      clearTimeout(p.timer)
      p.resolve(message as Record<string, unknown>)
    }
    if (this.buffer.length > 64 * 1024) this.buffer = ''
  }

  // Sends a request and resolves to the server's answer; rejects when the channel closed or the server did not answer in time.
  request(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new Error('the channel to the server is closed'))
    const id = this.next++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('the server did not answer'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.socket.write(JSON.stringify({ ...body, id }) + '\n')
    })
  }

  get open(): boolean {
    return !this.closed
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(new Error('the channel to the server closed'))
    }
    this.pending.clear()
    this.socket.destroy()
  }
}
