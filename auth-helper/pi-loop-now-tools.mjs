// Loop Now's own tools for Pi: drawing for an Agent of a project, the browser for one that may use the person's Chrome.
// Loop Now loads this extension (-e) with loopctl in LOOP_NOW_TOOLS_LOOPCTL and its MCP servers in LOOP_NOW_TOOLS (JSON: a
// list of {name, args, tools}, the tools as the server lists them: name, description, inputSchema, annotations). Each tool
// becomes a direct Pi tool, named as Pi names an MCP server's tools (mcp__loop_now_browser__<tool>); the first call of a
// server's tool starts it (`<loopctl> browser mcp`, which inherits the Agent's LOOPCTL_AGENT_URL and LOOPCTL_AGENT_TOKEN
// from Pi's environment) for the session, and the session's end stops it. Pi's own MCP support is not used: without the
// person's own configuration Loop Now runs Pi with --no-mcp, and Pi cannot connect one server only. A call carries Pi's
// tool call id (_meta loop-now/toolCallId) so that a picture is kept with that call in the run record. The Loop Now
// server checks every call, and asks the person where one has to be asked.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const PROTOCOL = '2025-06-18'
const START_TIMEOUT_MS = 15_000

// Client is one MCP session with a server of loopctl, over its stdin and stdout (one JSON-RPC message a line).
export class Client {
  constructor(command, args, env = process.env) {
    this.next = 0
    this.pending = new Map()
    this.closed = null
    this.child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], env })
    this.child.on('error', (err) => this.end(err))
    this.child.on('exit', (code, signal) => this.end(new Error(`the ${args[0]} tools ended (${signal ?? `exit ${code}`})`)))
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
    if (m.error) p.reject(new Error(m.error.message ?? 'the tools answered with an error'))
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

// tool is the Pi tool for one MCP tool of a server; client.request sends to the server.
export function tool(client, server, t) {
  const kind = server.name.replace(/^loop-now-/, '')
  return {
    name: `mcp__${server.name.replaceAll('-', '_')}__${t.name}`,
    label: `${kind[0].toUpperCase()}${kind.slice(1)}: ${t.name}`,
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

// session is a server for the length of Pi's session: its process is started by the first call (an extension may load
// where no session starts); calls made while it starts wait for it.
function session(command, server) {
  let client = null
  let ready = null
  const connect = () => {
    if (!client || client.closed) {
      const c = new Client(command, server.args)
      client = c
      ready = c.start().then(
        () => c,
        (err) => {
          c.close()
          throw new Error(`Loop Now's ${server.args[0]} tools did not start: ${err instanceof Error ? err.message : String(err)}`)
        },
      )
    }
    return ready
  }
  return {
    async request(method, params, signal) {
      const c = await connect()
      return await c.request(method, params, signal)
    },
    close() {
      client?.close()
      client = null
    },
  }
}

export default function install(pi) {
  const command = process.env.LOOP_NOW_TOOLS_LOOPCTL
  let servers
  try {
    servers = JSON.parse(process.env.LOOP_NOW_TOOLS ?? '')
  } catch {
    servers = null
  }
  if (!command || !Array.isArray(servers)) {
    process.stderr.write("Loop Now's tools: LOOP_NOW_TOOLS_LOOPCTL or LOOP_NOW_TOOLS is missing\n")
    return
  }
  const sessions = servers.map((server) => {
    const s = session(command, server)
    for (const t of server.tools) pi.registerTool(tool(s, server, t))
    return s
  })
  pi.on('session_shutdown', () => {
    for (const s of sessions) s.close()
  })
}
