// Reopening the app with its profile argument after Squirrel.Mac swapped the new version in.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { after, describe, test } from 'node:test'
import { relaunchArgs, startRelauncher } from './relaunch'

const dir = mkdtempSync(join(tmpdir(), 'loop-now-relaunch-test-'))
after(() => rmSync(dir, { recursive: true, force: true }))

const plist = (version: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>\n`

const waitFor = async (file: string, ms: number) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    try {
      return readFileSync(file, 'utf8')
    } catch {
      await sleep(50)
    }
  }
  return undefined
}

describe('Reopening after an update', () => {
  test('Only a profile given as an argument or in the environment needs passing on; desktop.json is read again anyway', () => {
    assert.deepEqual(relaunchArgs(['/Applications/Loop Now.app/Contents/MacOS/Loop Now', '--profile=trial'], {}), ['--profile=trial'])
    assert.deepEqual(relaunchArgs(['/x/Loop Now', '--hidden'], { LOOP_NOW_DESKTOP_PROFILE: '/Users/Shared/lnv-try/profile' }), ['--profile=/Users/Shared/lnv-try/profile'])
    assert.equal(relaunchArgs(['/x/Loop Now'], {}), undefined)
    assert.deepEqual(relaunchArgs(['/x/Loop Now', '--profile=default'], {}), ['--profile=default'])
  })

  test('Waits for the app to exit and the new version to be in place, then opens it with the profile', { skip: process.platform !== 'darwin' && 'macOS only (PlistBuddy)' }, async () => {
    const bundle = join(dir, 'Loop Now.app')
    mkdirSync(join(bundle, 'Contents'), { recursive: true })
    writeFileSync(join(bundle, 'Contents', 'Info.plist'), plist('0.3.9'))
    const opened = join(dir, 'opened.txt')
    const opener = join(dir, 'open.sh')
    writeFileSync(opener, `#!/bin/sh\nprintf '%s\\n' "$@" > '${opened}'\n`, { mode: 0o755 })
    const app = spawn('/bin/sleep', ['0.3'])
    startRelauncher({ pid: app.pid!, bundle, version: '0.4.0', args: ['--profile=trial'], opener, pollMs: 50, versionWaitMs: 5_000 })
    await sleep(800)
    assert.equal(await waitFor(opened, 10), undefined, 'not opened while the old version is still in place')
    writeFileSync(join(bundle, 'Contents', 'Info.plist'), plist('0.4.0'))
    assert.equal(await waitFor(opened, 5_000), `-n\n${bundle}\n--args\n--profile=trial\n`)
  })

  test('Opens the old version with the profile when the new one never arrives', { skip: process.platform !== 'darwin' && 'macOS only (PlistBuddy)' }, async () => {
    const bundle = join(dir, 'Old.app')
    mkdirSync(join(bundle, 'Contents'), { recursive: true })
    writeFileSync(join(bundle, 'Contents', 'Info.plist'), plist('0.3.9'))
    const opened = join(dir, 'opened-old.txt')
    const opener = join(dir, 'open-old.sh')
    writeFileSync(opener, `#!/bin/sh\nprintf '%s\\n' "$@" > '${opened}'\n`, { mode: 0o755 })
    const app = spawn('/bin/sleep', ['0.1'])
    startRelauncher({ pid: app.pid!, bundle, version: '0.4.0', args: ['--profile=trial'], opener, pollMs: 50, versionWaitMs: 300 })
    assert.equal(await waitFor(opened, 5_000), `-n\n${bundle}\n--args\n--profile=trial\n`)
  })
})
