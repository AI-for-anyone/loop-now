// The server is gone (it crashed or was killed): the host must end by itself, because nobody is left to stop it.
// The server's death ends the host's standard input and leaves nobody reading its two output pipes; the tests do these
// apart and together. Every test has a host of its own, so they run at the same time.

import assert from 'node:assert/strict'
import { after, describe, it, type TestContext } from 'node:test'

import { Fixtures, HostHarness, type PayloadOptions } from './harness.ts'

// The host gives plugins 4 seconds and ends at the latest 1 second after that; the rest is for a slow computer.
const GONE = 6_000

const fx = new Fixtures()
after(() => fx.cleanup())

async function hostWith(t: TestContext, id: string, code: string, options: PayloadOptions = {}): Promise<HostHarness> {
  const host = await HostHarness.start()
  t.after(() => host.close())
  assert.deepEqual((await host.load(fx.write(id, { 'index.ts': code }, options))).payload, { ok: true })
  return host
}

describe('The server is gone', { concurrency: true }, () => {
  it('Nobody reads the pipes while a plugin logs every 20 ms: the host ends within a second', async (t) => {
    const host = await hostWith(t, 'ticker', `export default function (api) { setInterval(() => api.log.info('tick'), 20) }`)
    await host.waitLog('ticker', /tick/)
    host.breakPipes()
    const exit = await host.exitWithin(1_000)
    assert.ok(exit, 'the host is still running')
    assert.deepEqual(exit, { code: 1, signal: null })
  })

  it('Nobody reads the pipes while a plugin writes to standard error: the host ends within a second', async (t) => {
    const host = await hostWith(t, 'writer', `export default function () { setInterval(() => process.stderr.write('tick\\n'), 20) }`)
    await host.waitStderr((lines) => lines.includes('[writer] tick'))
    host.breakPipes()
    const exit = await host.exitWithin(1_000)
    assert.ok(exit, 'the host is still running')
    assert.deepEqual(exit, { code: 1, signal: null })
  })

  it('Standard input ends and the unload of a plugin never finishes: the host ends', async (t) => {
    const host = await hostWith(t, 'endless', `export default function (api) { api.lifecycle.on('stop', () => new Promise(() => {})) }`)
    host.endInput()
    assert.ok(await host.exitWithin(GONE), 'the host is still running')
  })

  it('Standard input ends and the unload of a plugin blocks the thread: the host ends', async (t) => {
    // Atomics.wait blocks like an endless loop does, without using the processor.
    const host = await hostWith(
      t,
      'blocker',
      `export default function (api) { api.lifecycle.on('stop', () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0) }) }`,
    )
    host.endInput()
    assert.ok(await host.exitWithin(GONE), 'the host is still running')
  })

  it('Standard input ends and the pipes stay open but full: the host ends', async (t) => {
    const host = await hostWith(
      t,
      'chatty',
      `export default function (api) { api.lifecycle.on('stop', () => { for (let i = 0; i < 64; i++) api.log.info('x'.repeat(64 << 10)) }) }`,
    )
    host.stopReading()
    host.endInput()
    assert.ok(await host.exitWithin(GONE), 'the host is still running')
  })

  it('Standard input ends and the pipes break while plugins unload: the host ends', async (t) => {
    const host = await hostWith(
      t,
      'closing',
      `export default function (api) {
        api.lifecycle.on('stop', async () => {
          api.log.info('unloading')
          await new Promise((r) => setTimeout(r, 1000))
          api.log.info('nobody hears this')
          await new Promise(() => {})
        })
      }`,
    )
    host.endInput()
    await host.waitLog('closing', /^unloading$/)
    host.breakPipes()
    assert.ok(await host.exitWithin(GONE), 'the host is still running')
  })

  it('A broken pipe of a plugin itself does not end the host', async (t) => {
    const host = await hostWith(
      t,
      'piper',
      `import { spawn } from 'node:child_process'
      export default function (api) {
        api.on('run.ended', () => {
          const child = spawn('/bin/sh', ['-c', 'exec 0<&-; echo closed; exec sleep 5'], { stdio: ['pipe', 'pipe', 'ignore'] })
          child.stdout.once('data', () => {
            child.stdin.write('nobody reads this')
            setTimeout(() => { child.kill(); api.log.info('still here') }, 200)
          })
        })
      }`,
      { events: ['run.ended'] },
    )
    await host.event('piper', { type: 'run.ended' })
    await host.waitLog('piper', /^Uncaught exception: write EPIPE/)
    await host.waitLog('piper', /^still here$/)
  })

  it('A normal shutdown delivers the last lines a plugin writes on unload', async (t) => {
    const host = await hostWith(
      t,
      'polite',
      `export default function (api) {
        api.lifecycle.on('stop', async () => {
          await new Promise((r) => setTimeout(r, 1000))
          process.stderr.write('last line, no newline')
          api.log.info('last log')
        })
      }`,
    )
    assert.deepEqual(await host.shutdown(), { code: 0, signal: null })
    await host.waitLog('polite', /^last log$/)
    await host.waitStderr((lines) => lines.includes('[polite] last line, no newline'))
  })
})
