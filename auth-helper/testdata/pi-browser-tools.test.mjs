// Tests of Loop Now's browser tools extension for Pi (../pi-browser-tools.mjs), run by TestPiBrowserToolsExtension with
// node --test, against a fake of loopctl's browser MCP server (fake-browser-mcp.mjs).
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import install, { PREFIX } from '../pi-browser-tools.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = mkdtempSync(path.join(tmpdir(), 'pi-browser-'))
after(() => rmSync(root, { recursive: true, force: true }))

// loopctl is a script that runs the fake server with this node.
const loopctl = path.join(root, 'loopctl')
writeFileSync(loopctl, `#!/bin/sh\nexec "${process.execPath}" "${path.join(here, 'fake-browser-mcp.mjs')}" "$@"\n`)
chmodSync(loopctl, 0o755)

const TOOLS = [
  { name: 'tabs_create', description: 'Open a page', inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }, annotations: { readOnlyHint: false, openWorldHint: true } },
  { name: 'screenshot', description: 'Take a screenshot', inputSchema: { type: 'object', properties: { tabId: { type: 'integer' } } }, annotations: { readOnlyHint: true, openWorldHint: true } },
  { name: 'click', description: 'Click', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: false, openWorldHint: true } },
  { name: 'wait', description: 'Wait', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true, openWorldHint: true } },
]

let n = 0
// load installs the extension into a fake Pi, in Pi's environment (kept for the test: the server process inherits it),
// with a server log of its own, and returns the Pi and the log reader.
function load(env = {}) {
  const log = path.join(root, `log-${++n}.jsonl`)
  Object.assign(process.env, { LOOP_NOW_BROWSER_MCP: loopctl, LOOP_NOW_BROWSER_TOOLS: JSON.stringify(TOOLS), FAKE_MCP_LOG: log, LOOPCTL_AGENT_URL: 'http://127.0.0.1:1/agent' }, env)
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]
  const pi = { tools: new Map(), handlers: new Map() }
  pi.registerTool = (t) => pi.tools.set(t.name, t)
  pi.on = (event, fn) => pi.handlers.set(event, fn)
  install(pi)
  const read = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
  return { pi, read }
}

const waitFor = async (fn) => {
  for (let i = 0; i < 200; i++) {
    if (fn()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.fail('timed out')
}

test('each tool becomes a direct Pi tool named as Pi names an MCP tool, and nothing starts before a call', () => {
  const { pi, read } = load()
  assert.deepEqual([...pi.tools.keys()], TOOLS.map((t) => PREFIX + t.name))
  const t = pi.tools.get('mcp__loop_now_browser__tabs_create')
  assert.equal(t.description, 'Open a page')
  assert.deepEqual(t.parameters, TOOLS[0].inputSchema)
  assert.deepEqual(t.annotations, { readOnlyHint: false, openWorldHint: true })
  assert.equal(typeof pi.handlers.get('session_shutdown'), 'function')
  assert.deepEqual(read(), [])
})

test('a call goes to the server with its arguments and Pi tool call id; the server inherits the Agent identity', async () => {
  const { pi, read } = load()
  const [a, b] = await Promise.all([
    pi.tools.get(PREFIX + 'tabs_create').execute('call_1', { url: 'https://example.com/' }, undefined),
    pi.tools.get(PREFIX + 'tabs_create').execute('call_2', { url: 'https://example.org/' }, undefined),
  ])
  assert.equal(a.isError, false)
  assert.deepEqual(JSON.parse(a.content[0].text), { name: 'tabs_create', args: { url: 'https://example.com/' }, meta: { 'loop-now/toolCallId': 'call_1' }, url: 'http://127.0.0.1:1/agent' })
  assert.equal(JSON.parse(b.content[0].text).meta['loop-now/toolCallId'], 'call_2')
  const log = read()
  assert.equal(log.filter((m) => m.start).length, 1, 'one server for the session')
  assert.deepEqual(log[0].start, ['browser', 'mcp'])
  assert.equal(log.filter((m) => m.method === 'initialize').length, 1)
  const shot = await pi.tools.get(PREFIX + 'screenshot').execute('call_3', { tabId: 1 }, undefined)
  assert.deepEqual(shot.content, [{ type: 'text', text: 'shot' }, { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' }])
  const failed = await pi.tools.get(PREFIX + 'click').execute('call_4', {}, undefined)
  assert.equal(failed.isError, true)
  assert.equal(failed.content[0].text, 'not your tab')
  pi.handlers.get('session_shutdown')()
  await waitFor(() => read().some((m) => m.end))
})

test('a call Pi aborts is cancelled at the server and ends at once', async () => {
  const { pi, read } = load()
  const abort = new AbortController()
  const pending = pi.tools.get(PREFIX + 'wait').execute('call_9', {}, abort.signal)
  await waitFor(() => read().some((m) => m.method === 'tools/call'))
  abort.abort()
  const res = await pending
  assert.equal(res.isError, true)
  await waitFor(() => read().some((m) => m.method === 'notifications/cancelled'))
  const id = read().find((m) => m.method === 'tools/call').id
  assert.equal(read().find((m) => m.method === 'notifications/cancelled').params.requestId, id)
  pi.handlers.get('session_shutdown')()
  await waitFor(() => read().some((m) => m.end))
  // The next session starts its own server.
  const again = await pi.tools.get(PREFIX + 'tabs_create').execute('call_10', { url: 'https://example.com/' }, undefined)
  assert.equal(again.isError, false)
  assert.equal(read().filter((m) => m.start).length, 2)
  pi.handlers.get('session_shutdown')()
  await waitFor(() => read().filter((m) => m.end).length === 2)
})

test('a server that cannot start is an error result, not a crash', async () => {
  const { pi } = load({ LOOP_NOW_BROWSER_MCP: path.join(root, 'missing') })
  const res = await pi.tools.get(PREFIX + 'tabs_create').execute('call_1', { url: 'https://example.com/' }, undefined)
  assert.equal(res.isError, true)
  assert.match(res.content[0].text, /did not start/)
})

test('without loopctl or the tools nothing is registered', () => {
  assert.equal(load({ LOOP_NOW_BROWSER_MCP: undefined }).pi.tools.size, 0)
  assert.equal(load({ LOOP_NOW_BROWSER_TOOLS: 'nope' }).pi.tools.size, 0)
})
