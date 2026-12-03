// The macOS packaging switch (electron-builder.config.js: Developer ID with notarization when release.yml provides an identity, ad-hoc
// otherwise; signed but not notarized for trial builds with LOOP_NOW_NOTARIZE=false), notarization that outlasts network errors during
// Apple's long waits, and the update info rewritten after the DMG is signed and stapled (scripts/notarize.js).
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { after, describe, test } from 'node:test'

const configPath = require.resolve('../electron-builder.config.js')
const signingNames = ['LOOP_NOW_CODESIGN_IDENTITY', 'LOOP_NOW_NOTARIZE', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'LOOP_NOW_DESKTOP_BUNDLE']

// Loads the packaging config afresh with exactly these signing variables set.
function loadConfig(env: Record<string, string>) {
  const saved = Object.fromEntries(signingNames.map((name) => [name, process.env[name]]))
  for (const name of signingNames) delete process.env[name]
  Object.assign(process.env, { LOOP_NOW_DESKTOP_BUNDLE: tmpdir() }, env)
  delete require.cache[configPath]
  try {
    return require(configPath)
  } finally {
    delete require.cache[configPath]
    for (const name of signingNames) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  }
}

const notaryKey = { APPLE_API_KEY: '/tmp/AuthKey_TEST.p8', APPLE_API_KEY_ID: 'TEST', APPLE_API_ISSUER: '00000000-0000-0000-0000-000000000000' }

describe('macOS signing', () => {
  test('Without an identity the app is ad-hoc signed as before: no hardened runtime, no notarization', () => {
    const { mac, dmg, afterSign } = loadConfig({})
    assert.deepEqual([mac.identity, mac.hardenedRuntime, mac.notarize, dmg.sign, afterSign], ['-', false, false, undefined, undefined])
    assert.deepEqual(mac.signIgnore, ['/Contents/Resources/server/loopctl-dist/', '/Contents/Resources/bin/'])
    assert.deepEqual(loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: '-' }).mac.identity, '-')
  })

  test('With a Developer ID identity the app is signed with the hardened runtime and notarized; loopctl-dist keeps its own signatures', () => {
    const { mac, dmg, afterSign } = loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: '0123456789ABCDEF0123456789ABCDEF01234567', ...notaryKey })
    assert.deepEqual([mac.identity, mac.hardenedRuntime], ['0123456789ABCDEF0123456789ABCDEF01234567', true])
    // Notarized by the afterSign hook rather than electron-builder's own notarization, which gives up on the first network error.
    assert.deepEqual([mac.notarize, afterSign], [false, './scripts/notarize.js'])
    // The DMG is signed after it is built, by scripts/notarize.js, together with its notarization.
    assert.equal(dmg.sign, undefined)
    assert.deepEqual(mac.signIgnore, ['/Contents/Resources/server/loopctl-dist/', '/Contents/Resources/bin/'])
  })

  test('A Developer ID build without the notarization key fails instead of shipping an app macOS would refuse', () => {
    assert.throws(() => loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: 'ABC', APPLE_API_KEY_ID: 'TEST' }), /APPLE_API_KEY, APPLE_API_ISSUER/)
    assert.throws(() => loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: 'ABC', LOOP_NOW_NOTARIZE: 'true' }), /APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER/)
  })

  // Trial builds (release.yml's notarize input off): the same signature, entitlements and hardened runtime as a release, without Apple's
  // wait; nothing about notarization is needed then.
  test('With LOOP_NOW_NOTARIZE=false a Developer ID build is signed the same way but not notarized', () => {
    const identity = '0123456789ABCDEF0123456789ABCDEF01234567'
    const signedOnly = loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: identity, LOOP_NOW_NOTARIZE: 'false' })
    const released = loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: identity, ...notaryKey })
    assert.deepEqual([signedOnly.mac.notarize, signedOnly.afterSign], [false, undefined])
    assert.deepEqual({ ...signedOnly.mac }, { ...released.mac })
    assert.deepEqual(loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: identity, LOOP_NOW_NOTARIZE: 'true', ...notaryKey }).afterSign, './scripts/notarize.js')
  })

  test('LOOP_NOW_NOTARIZE is true or false; anything else fails rather than guessing', () => {
    assert.throws(() => loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: 'ABC', LOOP_NOW_NOTARIZE: 'no', ...notaryKey }), /LOOP_NOW_NOTARIZE must be true or false, not "no"/)
    assert.throws(() => loadConfig({ LOOP_NOW_NOTARIZE: '0' }), /LOOP_NOW_NOTARIZE must be true or false/)
    assert.equal(loadConfig({ LOOP_NOW_NOTARIZE: 'false' }).mac.identity, '-')
  })

  // Under the hardened runtime V8 needs these, in the app and in the bundled Node (signed with the inherited entitlements); without them
  // Node stops at start with "Failed to reserve virtual memory for CodeRange". get-task-allow would fail notarization.
  test('The app and every program inside it get the JIT entitlements and nothing notarization refuses', () => {
    const { mac } = loadConfig({})
    assert.equal(mac.entitlements, 'build/entitlements.mac.plist')
    assert.equal(mac.entitlementsInherit, 'build/entitlements.mac.plist')
    const plist = readFileSync(join(__dirname, '..', mac.entitlements), 'utf8')
    const keys = [...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1])
    assert.deepEqual(keys, [
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
      'com.apple.security.cs.disable-library-validation',
    ])
  })
})

describe('Update info after the DMG is stapled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-now-dmg-'))
  after(() => rmSync(dir, { recursive: true, force: true }))
  const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap')
  const { refreshUpdateInfo } = require('../scripts/notarize.js')
  const sha512 = (file: string) => createHash('sha512').update(readFileSync(file)).digest('base64')

  test('The DMG entry of latest-mac.yml and the DMG blockmap describe the stapled file; the zip entries stay as they were', async () => {
    const dmg = join(dir, 'loop-now-desktop-1.2.3-mac-arm64.dmg')
    const zip = join(dir, 'loop-now-desktop-1.2.3-mac-arm64.zip')
    writeFileSync(dmg, randomBytes(300_000))
    writeFileSync(zip, randomBytes(1000))
    const before = await buildBlockMap(dmg, 'gzip', `${dmg}.blockmap`)
    const yml = (dmgSha: string, dmgSize: number) =>
      [
        'version: 1.2.3',
        'files:',
        '  - url: loop-now-desktop-1.2.3-mac-arm64.zip',
        `    sha512: ${sha512(zip)}`,
        '    size: 1000',
        '  - url: loop-now-desktop-1.2.3-mac-arm64.dmg',
        `    sha512: ${dmgSha}`,
        `    size: ${dmgSize}`,
        'path: loop-now-desktop-1.2.3-mac-arm64.zip',
        `sha512: ${sha512(zip)}`,
        "releaseDate: '2026-12-01T00:00:00.000Z'",
        '',
      ].join('\n')
    writeFileSync(join(dir, 'latest-mac.yml'), yml(before.sha512, before.size))
    // Stapling appends the notarization ticket to the DMG.
    appendFileSync(dmg, randomBytes(9000))

    await refreshUpdateInfo(dmg)

    assert.equal(readFileSync(join(dir, 'latest-mac.yml'), 'utf8'), yml(sha512(dmg), 309_000))
    const blockmap = JSON.parse(gunzipSync(readFileSync(`${dmg}.blockmap`)).toString())
    assert.equal(
      blockmap.files[0].sizes.reduce((sum: number, size: number) => sum + size, 0),
      309_000,
    )
  })

  test('A DMG that latest-mac.yml does not list is an error', async () => {
    const other = join(dir, 'other.dmg')
    writeFileSync(other, 'x')
    await assert.rejects(refreshUpdateInfo(other), /latest-mac\.yml has no entry for other\.dmg/)
  })
})

describe('Notarization', () => {
  const { notarize, notarizeApp } = require('../scripts/notarize.js')
  const offline = (): never => {
    throw new Error('Command failed: xcrun notarytool (The Internet connection appears to be offline.)')
  }
  const env = { APPLE_API_KEY: '/tmp/AuthKey_TEST.p8', APPLE_API_KEY_ID: 'TEST', APPLE_API_ISSUER: 'ISSUER' }

  // A fake xcrun/ditto: each command name maps to the answers it gives in turn (a function throws instead of answering).
  function fakeRun(answers: Record<string, Array<string | (() => never)>>) {
    const calls: string[][] = []
    const run = (command: string, args: string[]) => {
      calls.push([command, ...args])
      const key = command === 'xcrun' ? `${args[0]} ${args[1]}` : command
      const next = answers[key]?.shift()
      if (next === undefined) throw new Error(`unexpected command: ${command} ${args.join(' ')}`)
      return typeof next === 'function' ? next() : next
    }
    return { run, calls }
  }
  const options = (run: unknown) => ({ run, env, sleep: async () => undefined, log: () => undefined, pollMs: 1, now: () => 0 })
  const json = (value: object) => JSON.stringify(value)

  test('Network errors while waiting for Apple are retried; the ticket is stapled once the submission is accepted', async () => {
    const { run, calls } = fakeRun({
      'notarytool submit': [json({ id: 'sub-1', message: 'Successfully uploaded file' })],
      'notarytool info': [offline, offline, json({ id: 'sub-1', status: 'In Progress' }), json({ id: 'sub-1', status: 'Accepted' })],
      'stapler staple': [offline, 'The staple and validate action worked!'],
    })
    assert.equal(await notarize('/tmp/x.dmg', options(run)), 'sub-1')
    assert.deepEqual(calls[0], ['xcrun', 'notarytool', 'submit', '/tmp/x.dmg', '--key', '/tmp/AuthKey_TEST.p8', '--key-id', 'TEST', '--issuer', 'ISSUER', '--output-format', 'json', '--no-wait'])
    assert.deepEqual(calls.slice(-1)[0], ['xcrun', 'stapler', 'staple', '/tmp/x.dmg'])
    assert.equal(calls.filter((c) => c[2] === 'info').length, 4)
  })

  test('A failed upload is submitted again', async () => {
    const { run, calls } = fakeRun({
      'notarytool submit': [offline, json({ id: 'sub-2' })],
      'notarytool info': [json({ id: 'sub-2', status: 'Accepted' })],
      'stapler staple': ['ok'],
    })
    assert.equal(await notarize('/tmp/x.dmg', options(run)), 'sub-2')
    assert.equal(calls.filter((c) => c[2] === 'submit').length, 2)
  })

  test('A refused submission fails with its status, after printing Apple\'s log of what it refused', async () => {
    const logged: string[] = []
    const { run } = fakeRun({
      'notarytool submit': [json({ id: 'sub-3' })],
      'notarytool info': [json({ id: 'sub-3', status: 'Invalid', message: 'Processing complete' })],
      'notarytool log': [json({ issues: [{ path: 'Loop Now.app/Contents/MacOS/Loop Now', message: 'The binary is not signed.' }] })],
    })
    await assert.rejects(notarize('/tmp/x.dmg', { ...options(run), log: (line: string) => logged.push(line) }), /status Invalid \(submission sub-3\)/)
    assert.match(logged.join('\n'), /The binary is not signed/)
  })

  test('It gives up when Apple stays unreachable, or the wait passes its limit', async () => {
    const unreachable = fakeRun({ 'notarytool submit': [json({ id: 'sub-4' })], 'notarytool info': Array(30).fill(offline) })
    await assert.rejects(notarize('/tmp/x.dmg', { ...options(unreachable.run), maxErrors: 5 }), /5 times in a row/)
    let clock = 0
    const slow = fakeRun({ 'notarytool submit': [json({ id: 'sub-5' })], 'notarytool info': Array(30).fill(json({ id: 'sub-5', status: 'In Progress' })) })
    await assert.rejects(notarize('/tmp/x.dmg', { ...options(slow.run), now: () => (clock += 60_000), deadlineMs: 600_000 }), /still In Progress after 10 minutes/)
  })

  test('The app is sent as a zip made with ditto and the ticket is stapled to the app itself', async () => {
    const { run, calls } = fakeRun({
      ditto: [''],
      'notarytool submit': [json({ id: 'sub-6' })],
      'notarytool info': [json({ id: 'sub-6', status: 'Accepted' })],
      'stapler staple': ['ok'],
    })
    await notarizeApp('/out/mac-arm64/Loop Now.app', options(run))
    const [ditto, submit, , staple] = calls
    assert.deepEqual(ditto.slice(0, 6), ['ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', '/out/mac-arm64/Loop Now.app'])
    assert.equal(submit[3], ditto[6])
    assert.match(submit[3], /Loop Now\.zip$/)
    assert.deepEqual(staple, ['xcrun', 'stapler', 'staple', '/out/mac-arm64/Loop Now.app'])
  })
})

describe('Signing the DMG', () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-now-sign-dmg-'))
  after(() => rmSync(dir, { recursive: true, force: true }))
  const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap')
  const { signDmg } = require('../scripts/notarize.js')
  const sha512 = (file: string) => createHash('sha512').update(readFileSync(file)).digest('base64')
  const signingEnv = { LOOP_NOW_CODESIGN_IDENTITY: 'ABCDEF', CSC_KEYCHAIN: '/tmp/signing.keychain-db' }
  const notaryEnv = { APPLE_API_KEY: '/tmp/AuthKey_TEST.p8', APPLE_API_KEY_ID: 'TEST', APPLE_API_ISSUER: 'ISSUER' }

  // A DMG listed in latest-mac.yml; codesign and stapling append bytes to it, as the real tools do.
  async function dmgWithUpdateInfo(name: string) {
    const dmg = join(dir, `${name}.dmg`)
    writeFileSync(dmg, randomBytes(200_000))
    const { sha512: dmgSha, size } = await buildBlockMap(dmg, 'gzip', `${dmg}.blockmap`)
    writeFileSync(join(dir, 'latest-mac.yml'), `version: 1.2.3\nfiles:\n  - url: ${name}.dmg\n    sha512: ${dmgSha}\n    size: ${size}\n`)
    return dmg
  }
  function fakeTools(dmg: string) {
    const calls: string[][] = []
    const run = (command: string, args: string[]) => {
      calls.push([command, ...args])
      if (command === 'codesign') appendFileSync(dmg, randomBytes(5000))
      if (command === 'xcrun' && args[0] === 'notarytool' && args[1] === 'submit') return JSON.stringify({ id: 'sub-dmg' })
      if (command === 'xcrun' && args[0] === 'notarytool' && args[1] === 'info') return JSON.stringify({ id: 'sub-dmg', status: 'Accepted' })
      if (command === 'xcrun' && args[0] === 'stapler' && args[1] === 'staple') appendFileSync(dmg, randomBytes(3000))
      return ''
    }
    return { run, calls }
  }
  const quiet = { sleep: async () => undefined, pollMs: 1, now: () => 0 }

  test('A release DMG is signed, notarized, stapled and checked; the update info describes the final file', async () => {
    const dmg = await dmgWithUpdateInfo('release')
    const { run, calls } = fakeTools(dmg)
    await signDmg(dmg, { ...quiet, run, env: { ...signingEnv, ...notaryEnv }, log: () => undefined })
    assert.deepEqual(
      calls.map((call) => call.slice(0, 3).join(' ')),
      ['codesign --force --sign', 'xcrun notarytool submit', 'xcrun notarytool info', 'xcrun stapler staple', 'xcrun stapler validate'],
    )
    assert.deepEqual(calls[0], ['codesign', '--force', '--sign', 'ABCDEF', '--keychain', '/tmp/signing.keychain-db', '--timestamp', dmg])
    const info = readFileSync(join(dir, 'latest-mac.yml'), 'utf8')
    assert.ok(info.includes('size: 208000\n') && info.includes(`sha512: ${sha512(dmg)}`))
  })

  test('With LOOP_NOW_NOTARIZE=false the DMG is only signed, says so once, and the update info still describes the signed file', async () => {
    const dmg = await dmgWithUpdateInfo('trial')
    const { run, calls } = fakeTools(dmg)
    const logged: string[] = []
    await signDmg(dmg, { ...quiet, run, env: { ...signingEnv, LOOP_NOW_NOTARIZE: 'false' }, log: (line: string) => logged.push(line) })
    assert.deepEqual(calls, [['codesign', '--force', '--sign', 'ABCDEF', '--keychain', '/tmp/signing.keychain-db', '--timestamp', dmg]])
    assert.deepEqual(logged, ['trial.dmg: signed with the Developer ID, not notarized (LOOP_NOW_NOTARIZE=false)'])
    const info = readFileSync(join(dir, 'latest-mac.yml'), 'utf8')
    assert.ok(info.includes('size: 205000\n') && info.includes(`sha512: ${sha512(dmg)}`))
  })
})
