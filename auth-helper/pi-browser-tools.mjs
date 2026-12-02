// Loop Now's browser tools for Pi. Loop Now loads this extension (-e) for an Agent that may use the person's Chrome,
// with the tools in LOOP_NOW_BROWSER_TOOLS (JSON: name, description, inputSchema, annotations, as the MCP server lists
// them) and loopctl in LOOP_NOW_BROWSER_MCP. Each tool becomes a direct Pi tool, named as Pi names an MCP server's
// tools (mcp__loop_now_browser__<tool>); the first call starts loopctl's browser MCP server (`<loopctl> browser mcp`,
// which inherits the Agent's LOOPCTL_AGENT_URL and LOOPCTL_AGENT_TOKEN from Pi's environment) for the session, and the
// session's end stops it. Pi's own MCP support is not used: without the person's own configuration Loop Now runs Pi
// with --no-mcp, and Pi cannot connect one server only. A call carries Pi's tool call id (_meta loop-now/toolCallId) so
// that a screenshot is kept with that call in the run record. The Loop Now server checks every call and asks the
// person about acting ones.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

export const SERVER = 'loop-now-browser'
export const PREFIX = 'mcp__loop_now_browser__'
const PROTOCOL = '2025-06-18'
const START_TIMEOUT_MS = 15_000

// Client is one MCP session with the browser MCP server, over its stdin and stdout (one JSON-RPC message a line).
export class Client {
  constructor(command, args = ['browser', 'mcp'], env = process.env) {
    this.next = 0
    this.pending = new Map()
    this.closed = null
    this.child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], env })
    this.child.on('error', (err) => this.end(err))
    this.child.on('exit', (code, signal) => this.end(new Error(`the browser tools ended (${signal ?? `exit ${code}`})`)))
    this.child.stdin.on('error', () => {})
    createInterface({ input: this.child.stdout }).on('line', (line) => this.receive(line))
  }

  receive(line) {
    let m
    try {
      m = JSON.parse(line)
    } catch {
      return
    }
    const p = m.id === undefined || m.id === null ? undefined : this.pending.get(m.id)
    if (!p) return
    this.pending.delete(m.id)
    if (m.error) p.reject(new Error(m.error.message ?? 'the browser tools answered with an error'))
    else p.resolve(m.result)
  }

  end(err) {
    if (this.closed) return
    this.closed = err
    for (const p of this.pending.values()) p.reject(err)
    this.pending.clear()
  }

  send(message) {
    if (this.closed) return false
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
    return true
  }

  request(method, params, signal) {
    if (this.closed) return Promise.reject(this.closed)
    const id = ++this.next
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (!this.pending.delete(id)) return
        this.send({ method: 'notifications/cancelled', params: { requestId: id, reason: 'cancelled' } })
        reject(new Error('Cancelled.'))
      }
      this.pending.set(id, {
        resolve: (v) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(v)
        },
        reject: (e) => {
          signal?.removeEventListener('abort', onAbort)
          reject(e)
        },
      })
      if (signal?.aborted) return onAbort()
      signal?.addEventListener('abort', onAbort, { once: true })
      this.send({ id, method, params })
    })
  }

  async start() {
    await this.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'pi', version: '1' } }, AbortSignal.timeout(START_TIMEOUT_MS))
    this.send({ method: 'notifications/initialized' })
  }

  close() {
    this.end(new Error('closed'))
    this.child.stdin.end()
  }
}

// content is a tool result's content as Pi takes it: text and images.
export function content(result) {
  const out = []
  for (const c of Array.isArray(result?.content) ? result.content : []) {
    if (c?.type === 'text' && typeof c.text === 'string') out.push({ type: 'text', text: c.text })
    else if (c?.type === 'image' && typeof c.data === 'string') out.push({ type: 'image', data: c.data, mimeType: c.mimeType ?? 'image/png' })
  }
  return out.length > 0 ? out : [{ type: 'text', text: 'Done.' }]
}

// tool is the Pi tool for one MCP tool of the server; client.request sends to the server.
export function tool(client, t) {
  return {
    name: PREFIX + t.name,
    label: `Browser: ${t.name}`,
    description: t.description ?? '',
    parameters: t.inputSchema ?? { type: 'object', properties: {} },
    annotations: t.annotations,
    async execute(toolCallId, params, signal) {
      let result
      try {
        result = await client.request('tools/call', { name: t.name, arguments: params ?? {}, _meta: { 'loop-now/toolCallId': toolCallId } }, signal)
      } catch (err) {
        return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], details: undefined, isError: true }
      }
      return { content: content(result), details: undefined, isError: result?.isError === true }
    },
  }
}

export default function install(pi) {
  const command = process.env.LOOP_NOW_BROWSER_MCP
  let tools
  try {
    tools = JSON.parse(process.env.LOOP_NOW_BROWSER_TOOLS ?? '')
  } catch {
    tools = null
  }
  if (!command || !Array.isArray(tools)) {
    process.stderr.write('Loop Now browser tools: LOOP_NOW_BROWSER_MCP or LOOP_NOW_BROWSER_TOOLS is missing\n')
    return
  }
  // The server process is started by the first call of the session (an extension may load where no session starts);
  // calls made while it starts wait for it.
  let client = null
  let ready = null
  const connect = () => {
    if (!client || client.closed) {
      const c = new Client(command)
      client = c
      ready = c.start().then(
        () => c,
        (err) => {
          c.close()
          throw new Error(`Loop Now's browser tools did not start: ${err instanceof Error ? err.message : String(err)}`)
        },
      )
    }
    return ready
  }
  const session = {
    async request(method, params, signal) {
      const c = await connect()
      return await c.request(method, params, signal)
    },
  }
  for (const t of tools) if (t && typeof t.name === 'string') pi.registerTool(tool(session, t))
  pi.on('session_shutdown', () => {
    client?.close()
    client = null
  })
}
