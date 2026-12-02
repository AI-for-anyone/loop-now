// The macOS packaging switch (electron-builder.config.js: Developer ID with notarization when release.yml provides an identity, ad-hoc
// otherwise) and the update info rewritten after the DMG is stapled (scripts/notarize-dmg.js).
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { after, describe, test } from 'node:test'

const configPath = require.resolve('../electron-builder.config.js')
const signingNames = ['LOOP_NOW_CODESIGN_IDENTITY', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'LOOP_NOW_DESKTOP_BUNDLE']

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
    const { mac, dmg } = loadConfig({})
    assert.deepEqual([mac.identity, mac.hardenedRuntime, mac.notarize, dmg.sign], ['-', false, false, undefined])
    assert.deepEqual(mac.signIgnore, ['/Contents/Resources/server/loopctl-dist/', '/Contents/Resources/bin/'])
    assert.deepEqual(loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: '-' }).mac.identity, '-')
  })

  test('With a Developer ID identity the app is signed with the hardened runtime and notarized; loopctl-dist keeps its own signatures', () => {
    const { mac, dmg } = loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: '0123456789ABCDEF0123456789ABCDEF01234567', ...notaryKey })
    assert.deepEqual([mac.identity, mac.hardenedRuntime, mac.notarize], ['0123456789ABCDEF0123456789ABCDEF01234567', true, true])
    // The DMG is signed after it is built, by scripts/notarize-dmg.js, together with its notarization.
    assert.equal(dmg.sign, undefined)
    assert.deepEqual(mac.signIgnore, ['/Contents/Resources/server/loopctl-dist/', '/Contents/Resources/bin/'])
  })

  test('A Developer ID build without the notarization key fails instead of shipping an app macOS would refuse', () => {
    assert.throws(() => loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: 'ABC', APPLE_API_KEY_ID: 'TEST' }), /APPLE_API_KEY, APPLE_API_ISSUER/)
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
  const { refreshUpdateInfo } = require('../scripts/notarize-dmg.js')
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
