// A fake of loopctl's browser MCP server for pi-browser-tools.test.mjs: it appends every message it reads, and its
// start and end, to FAKE_MCP_LOG (one JSON line each). tools/call answers with what it was given (the tool, its
// arguments, _meta and LOOPCTL_AGENT_URL from its environment); screenshot answers with an image; wait never answers
// (until notifications/cancelled, which is logged).
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const log = (m) => appendFileSync(process.env.FAKE_MCP_LOG, JSON.stringify(m) + '\n')
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')

log({ start: process.argv.slice(2), pid: process.pid })
const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  const m = JSON.parse(line)
  log(m)
  if (m.method === 'initialize') reply(m.id, { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'loop-now-browser', version: '0' } })
  if (m.method !== 'tools/call') return
  const { name, arguments: args, _meta: meta } = m.params
  if (name === 'wait') return
  if (name === 'screenshot') return reply(m.id, { content: [{ type: 'text', text: 'shot' }, { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' }], isError: false })
  if (name === 'click') return reply(m.id, { content: [{ type: 'text', text: 'not your tab' }], isError: true })
  reply(m.id, { content: [{ type: 'text', text: JSON.stringify({ name, args, meta, url: process.env.LOOPCTL_AGENT_URL }) }], isError: false })
})
lines.on('close', () => log({ end: true }))
