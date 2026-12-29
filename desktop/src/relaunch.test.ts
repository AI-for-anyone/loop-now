// Reopening the app with its profile argument after Squirrel.Mac swapped the new version in, and never while its installer still works.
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
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>io.github.ai-for-anyone.loop-now</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>\n`

// For what must come: a slow computer may take long, and waitFor returns as soon as it is there.
const longWaitMs = 60_000

// The words in the file, or undefined when there are none in time. An empty file is not there yet: the fake launchctl below writes
// with "printf … > file", and the shell creates or empties the file before the words are in it.
const waitFor = async (file: string, ms: number) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    try {
      const words = readFileSync(file, 'utf8')
      if (words !== '') return words
    } catch {
      // Not created yet.
    }
    await sleep(50)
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

  // A bundle with an Info.plist, a fake launchctl that reports Squirrel's installer job (<bundle id>.ShipIt) as running while a marker
  // file exists, and a fake open that records its arguments. launchctl looks for the marker before it notes what it was asked, so a
  // test that has seen the note and then takes the marker away knows that this round still reports the installer as running. open
  // writes one line at a time, so its file gets its name only once all of them are in it.
  function scene(name: string, version = '0.3.9') {
    const root = join(dir, name)
    const bundle = join(root, 'Loop Now.app')
    mkdirSync(join(bundle, 'Contents'), { recursive: true })
    const setVersion = (v: string) => writeFileSync(join(bundle, 'Contents', 'Info.plist'), plist(v))
    setVersion(version)
    const installer = join(root, 'shipit-running')
    const asked = join(root, 'launchctl-args.txt')
    const launchctl = join(root, 'launchctl.sh')
    writeFileSync(
      launchctl,
      `#!/bin/sh\n[ -e '${installer}' ]; missing=$?\nprintf '%s\\n' "$*" > '${asked}'\n[ "$missing" = 0 ] || { echo 'Could not find service "'"$2"'" in domain for port' >&2; exit 113; }\nprintf '{\\n\\t"Label" = "%s";\\n\\t"LastExitStatus" = 0;\\n\\t"PID" = 4242;\\n};\\n' "$2"\n`,
      { mode: 0o755 },
    )
    const opened = join(root, 'opened.txt')
    const opener = join(root, 'open.sh')
    writeFileSync(opener, `#!/bin/sh\nprintf '%s\\n' "$@" > '${opened}.part'\nmv '${opened}.part' '${opened}'\n`, { mode: 0o755 })
    const log = join(root, 'shell.log')
    const installerRuns = (running: boolean) => (running ? writeFileSync(installer, '') : rmSync(installer, { force: true }))
    return { bundle, setVersion, installerRuns, asked, launchctl, opener, opened, log }
  }
  const fast = { pollMs: 50, installerGoneMs: 300, installerUnseenMs: 600, maxWaitMs: 60_000 }
  const logged = (file: string) => (readFileSync(file, 'utf8').trim().split('\n').pop() ?? '').replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ /, '')

  test('Waits for the app to exit and the new version to be in place, then opens it with the profile', { skip: process.platform !== 'darwin' && 'macOS only (PlistBuddy)' }, async () => {
    const s = scene('installed')
    s.installerRuns(true)
    const app = spawn('/bin/sleep', ['0.3'])
    startRelauncher({ pid: app.pid!, bundle: s.bundle, version: '0.4.0', args: ['--profile=trial'], opener: s.opener, launchctl: s.launchctl, log: s.log, ...fast })
    await sleep(800)
    assert.equal(await waitFor(s.opened, 10), undefined, 'not opened while the old version is still in place')
    // The installer checks the app in place and removes its backup after moving it in: not opened before it quits.
    s.setVersion('0.4.0')
    await sleep(500)
    assert.equal(await waitFor(s.opened, 10), undefined, 'not opened while the installer finishes')
    s.installerRuns(false)
    assert.equal(await waitFor(s.opened, longWaitMs), `-n\n${s.bundle}\n--args\n--profile=trial\n`)
    assert.equal(logged(s.log), 'Reopening after Restart and Update: version 0.4.0 is in place')
  })

  test('Opens the new version when the installer keeps running long after putting it in place', { skip: process.platform !== 'darwin' && 'macOS only (PlistBuddy)' }, async () => {
    const s = scene('lingering')
    s.installerRuns(true)
    const app = spawn('/bin/sleep', ['0.1'])
    startRelauncher({ pid: app.pid!, bundle: s.bundle, version: '0.4.0', args: ['--profile=trial'], opener: s.opener, launchctl: s.launchctl, log: s.log, ...fast, installerFinishMs: 400 })
    assert.ok(await waitFor(s.asked, longWaitMs))
    s.setVersion('0.4.0')
    assert.equal(await waitFor(s.opened, longWaitMs), `-n\n${s.bundle}\n--args\n--profile=trial\n`)
    assert.equal(logged(s.log), 'Reopening after Restart and Update: version 0.4.0 is in place; the installer was still running')
  })

  // Squirrel's installer copies and checks the whole app (about two minutes for ours) and cancels when the app is running again
  // ("App Still Running Error"), so the old version must not be opened while it works, however long that is.
  test('Never opens the old version while the installer is still running', { skip: process.platform !== 'darwin' && 'macOS only (PlistBuddy)' }, async () => {
    const s = scene('slow')
    s.installerRuns(true)
    const app = spawn('/bin/sleep', ['0.1'])
    startRelauncher({ pid: app.pid!, bundle: s.bundle, version: '0.4.0', args: ['--profile=trial'], opener: s.opener, launchctl: s.launchctl, log: s.log, ...fast, installerGoneMs: 2_000 })
    assert.equal(await waitFor(s.asked, longWaitMs), 'list io.github.ai-for-anyone.loop-now.ShipIt\n')
    // Well past the unseen wait.
    await sleep(1_500)
    assert.equal(await waitFor(s.opened, 10), undefined)
    // launchd restarts a failed installer after a couple of seconds: a short gap is not the end of the installation.
    s.installerRuns(false)
    await sleep(100)
    s.installerRuns(true)
    await sleep(600)
    assert.equal(await waitFor(s.opened, 10), undefined)
    s.setVersion('0.4.0')
    s.installerRuns(false)
    assert.equal(await waitFor(s.opened, longWaitMs), `-n\n${s.bundle}\n--args\n--profile=trial\n`)
  })

  test('Opens the old version with the profile once the installer stopped without installing the new one', { skip: process.platform !== 'darwin' && 'macOS only (PlistBuddy)' }, async () => {
    const s = scene('failed')
    s.installerRuns(true)
    const app = spawn('/bin/sleep', ['0.1'])
    startRelauncher({ pid: app.pid!, bundle: s.bundle, version: '0.4.0', args: ['--profile=trial'], opener: s.opener, launchctl: s.launchctl, log: s.log, ...fast })
    // The installer has been seen running before it stops.
    assert.ok(await waitFor(s.asked, longWaitMs))
    await sleep(200)
    assert.equal(await waitFor(s.opened, 10), undefined)
    s.installerRuns(false)
    assert.equal(await waitFor(s.opened, longWaitMs), `-n\n${s.bundle}\n--args\n--profile=trial\n`)
    assert.equal(logged(s.log), 'Reopening after Restart and Update: the installer stopped without installing version 0.4.0 (version 0.3.9 is in place)')
  })

  test('Opens what is there when no installer ever ran, or the installer outlasts the longest wait', { skip: process.platform !== 'darwin' && 'macOS only (PlistBuddy)' }, async () => {
    const none = scene('none')
    const app = spawn('/bin/sleep', ['0.1'])
    startRelauncher({ pid: app.pid!, bundle: none.bundle, version: '0.4.0', args: ['--profile=trial'], opener: none.opener, launchctl: none.launchctl, log: none.log, ...fast })
    assert.equal(await waitFor(none.opened, longWaitMs), `-n\n${none.bundle}\n--args\n--profile=trial\n`)
    assert.equal(logged(none.log), 'Reopening after Restart and Update: no installer ran (version 0.3.9 is in place)')

    const stuck = scene('stuck')
    stuck.installerRuns(true)
    const app2 = spawn('/bin/sleep', ['0.1'])
    startRelauncher({ pid: app2.pid!, bundle: stuck.bundle, version: '0.4.0', args: ['--profile=trial'], opener: stuck.opener, launchctl: stuck.launchctl, log: stuck.log, ...fast, maxWaitMs: 400 })
    assert.equal(await waitFor(stuck.opened, longWaitMs), `-n\n${stuck.bundle}\n--args\n--profile=trial\n`)
    assert.equal(logged(stuck.log), 'Reopening after Restart and Update: the installer was still running after the longest wait (version 0.3.9 is in place)')
  })

  // The installer's launchd job is named after the app's bundle identifier; Squirrel.Mac in the Electron we ship builds that name.
  test("Squirrel.Mac names its installer job after the bundle identifier with '.ShipIt'", { skip: process.platform !== 'darwin' && 'macOS only (Squirrel.Mac)' }, () => {
    const squirrel = join(__dirname, '..', 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'Frameworks', 'Squirrel.framework', 'Versions', 'A', 'Squirrel')
    assert.ok(readFileSync(squirrel).includes(Buffer.from('\0.ShipIt\0')))
  })
})
