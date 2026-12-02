import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findServer, loopbackServer, pairWith, PAIR_PATH } from '../src/connection.ts'

test('only Loop Now on this computer is an address the extension uses', () => {
  assert.equal(loopbackServer('8780'), 'http://127.0.0.1:8780')
  assert.equal(loopbackServer(' 127.0.0.1:53157 '), 'http://127.0.0.1:53157')
  assert.equal(loopbackServer('http://localhost:8780/'), 'http://localhost:8780')
  assert.equal(loopbackServer('http://[::1]:8780'), 'http://[::1]:8780')
  for (const bad of ['', 'example.com:8780', 'http://192.168.1.2:8780', 'http://127.0.0.1:8780/api', 'file:///etc', 'http://user:pw@127.0.0.1:1', 'ws://127.0.0.1:1']) {
    assert.equal(loopbackServer(bad), null, bad)
  }
})

const none = async () => null

test('the development folder wins, then a pairing, then native messaging', async () => {
  const folder = async () => ({ server: 'http://127.0.0.1:1', key: 'k1' })
  const paired = async () => ({ server: 'http://127.0.0.1:2', key: 'k2' })
  const native = async () => ({ server: 'http://127.0.0.1:3', key: 'k3' })
  assert.deepEqual(await findServer({ folder, paired, native }), { server: 'http://127.0.0.1:1', key: 'k1', source: 'folder' })
  assert.deepEqual(await findServer({ folder: none, paired, native }), { server: 'http://127.0.0.1:2', key: 'k2', source: 'pairing' })
  assert.deepEqual(await findServer({ folder: none, paired: none, native }), { server: 'http://127.0.0.1:3', key: 'k3', source: 'nativeHost' })
  assert.equal(await findServer({ folder: none, paired: none, native: none }), null)
})

test('a way that fails, answers an error or another computer is skipped', async () => {
  const thrown = async () => {
    throw new Error('Specified native messaging host not found.')
  }
  assert.equal(await findServer({ folder: none, paired: none, native: thrown }), null)
  assert.equal(await findServer({ folder: none, paired: none, native: async () => ({ error: 'start Loop Now' }) }), null)
  assert.equal(await findServer({ folder: async () => ({ server: 'http://10.0.0.5:8780', key: 'k' }), paired: none, native: none }), null)
  assert.equal(await findServer({ folder: async () => ({ server: 'http://127.0.0.1:1', key: '' }), paired: none, native: none }), null)
})

test('a pairing code is traded for the key at the server', async () => {
  const calls: { url: string; body: string }[] = []
  const ok = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: String(init?.body) })
    return new Response(JSON.stringify({ key: 'the-key' }), { status: 200 })
  }) as typeof fetch
  assert.equal(await pairWith('http://127.0.0.1:8780', ' K7QM-2XDA ', ok), 'the-key')
  assert.deepEqual(calls, [{ url: 'http://127.0.0.1:8780' + PAIR_PATH, body: '{"code":"K7QM-2XDA"}' }])
  const refused = (async () => new Response(JSON.stringify({ error: 'That code does not work.' }), { status: 403 })) as typeof fetch
  await assert.rejects(pairWith('http://127.0.0.1:8780', 'x', refused), /That code does not work/)
  const notLoopNow = (async () => new Response('<html>', { status: 404 })) as typeof fetch
  await assert.rejects(pairWith('http://127.0.0.1:8780', 'x', notLoopNow), /HTTP 404/)
})
