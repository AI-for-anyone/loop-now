// The update flow with a fake electron-updater and a fake Squirrel.Mac: what downloads by itself, what waits for the person, and what
// the restart confirmation says.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, test } from 'node:test'
import { stringsFor } from './strings'
import { trayItems } from './tray'
import { confirmRestart, installMode, parseCodesign, parseWork, UpdateChecker, updatePrompt, type RestartAnswer, type UpdatePrompt, type UpdateStatus, type Updater, type WorkInProgress } from './updates'

type FakeUpdater = Updater & EventEmitter & { checks: number; downloads: number; installs: number; failDownload?: Error }

const fakeUpdater = (): FakeUpdater => {
  const updater = Object.assign(new EventEmitter(), {
    autoDownload: true,
    autoInstallOnAppQuit: false,
    allowPrerelease: false,
    allowDowngrade: true,
    channel: null,
    autoRunAppAfterInstall: true,
    logger: null,
    checks: 0,
    downloads: 0,
    installs: 0,
    failDownload: undefined as Error | undefined,
    checkForUpdates: async () => {
      updater.checks++
    },
    downloadUpdate: async () => {
      updater.downloads++
      if (updater.failDownload) throw updater.failDownload
      return []
    },
    quitAndInstall: () => {
      updater.installs++
    },
  })
  return updater
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

const setup = (mode: 'auto' | 'notify', current = '0.3.9', automatic = true) => {
  const updater = fakeUpdater()
  const native = new EventEmitter()
  const notes: string[] = []
  const checker = new UpdateChecker(updater, (n) => notes.push(n), { mode, current, native, automatic })
  const seen: UpdateStatus[] = []
  checker.on('change', (status) => seen.push(status))
  return { updater, native, notes, checker, seen }
}

describe('Updating by itself', () => {
  test('A signed release downloads a new version in the background and waits for the person to install it', async () => {
    const { updater, native, checker, seen } = setup('auto')
    assert.deepEqual([updater.autoDownload, updater.autoInstallOnAppQuit, updater.allowPrerelease, updater.allowDowngrade, updater.channel], [false, true, true, false, null])
    updater.emit('update-available', { version: '0.4.0' })
    updater.emit('update-available', { version: '0.4.0' })
    await settle()
    assert.equal(updater.downloads, 1)
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.0' })
    // electron-updater says downloaded before Squirrel.Mac has taken the update; only Squirrel's word makes it installable.
    updater.emit('update-downloaded', { version: '0.4.0' })
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.0' })
    native.emit('update-downloaded')
    assert.deepEqual(checker.status, { state: 'downloaded', version: '0.4.0' })
    assert.deepEqual(seen, [
      { state: 'downloading', version: '0.4.0' },
      { state: 'downloaded', version: '0.4.0' },
    ])
    // Later checks find the same version and leave it be; nothing installs until the person says so.
    updater.emit('update-available', { version: '0.4.0' })
    await settle()
    assert.equal(updater.downloads, 1)
    assert.equal(updater.installs, 0)
    assert.equal(checker.install(), true)
    assert.equal(updater.installs, 1)
    assert.equal(updater.autoRunAppAfterInstall, true)
  })

  test('An app that reopens itself with its profile keeps Squirrel.Mac from opening it on the default profile', () => {
    const { updater, native, checker } = setup('auto')
    updater.emit('update-available', { version: '0.4.0' })
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    assert.equal(checker.install('self'), true)
    assert.deepEqual([updater.installs, updater.autoRunAppAfterInstall], [1, false])
  })

  test('A newer version found after one was downloaded is downloaded in its place', async () => {
    const { updater, native, checker } = setup('auto')
    updater.emit('update-available', { version: '0.4.0' })
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    updater.emit('update-available', { version: '0.4.1' })
    await settle()
    assert.equal(updater.downloads, 2)
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.1' })
    assert.equal(checker.install(), false)
    updater.emit('update-downloaded', { version: '0.4.1' })
    native.emit('update-downloaded')
    assert.deepEqual(checker.status, { state: 'downloaded', version: '0.4.1' })
  })

  test('A local or unsigned build only points to the download page, as before', async () => {
    const { updater, checker, seen } = setup('notify')
    assert.deepEqual([updater.autoDownload, updater.autoInstallOnAppQuit, updater.allowPrerelease, updater.allowDowngrade, updater.channel], [false, false, true, false, null])
    updater.emit('update-available', { version: '0.4.0' })
    updater.emit('update-available', { version: '0.4.0' })
    await settle()
    assert.equal(updater.downloads, 0)
    assert.deepEqual(seen, [{ state: 'available', version: '0.4.0' }])
    assert.equal(checker.install(), false)
    assert.equal(updater.installs, 0)
  })

  test('An installed release never installs a pre-release by itself; an installed pre-release takes the next one', async () => {
    const stable = setup('auto', '0.3.9')
    stable.updater.emit('update-available', { version: '0.4.0-beta.1' })
    await settle()
    assert.equal(stable.updater.downloads, 0)
    assert.deepEqual(stable.checker.status, { state: 'available', version: '0.4.0-beta.1' })
    const beta = setup('auto', '0.4.0-beta.1')
    beta.updater.emit('update-available', { version: '0.4.0-beta.2' })
    await settle()
    assert.equal(beta.updater.downloads, 1)
  })

  test('A failed download can be started again by hand and is tried again at the next check', async () => {
    const { updater, notes, checker } = setup('auto')
    updater.failDownload = new Error('net::ERR_CONNECTION_RESET')
    updater.emit('update-available', { version: '0.4.0' })
    await settle()
    assert.deepEqual(checker.status, { state: 'downloadable', version: '0.4.0' })
    assert.deepEqual(notes, ['Downloading version 0.4.0 failed: net::ERR_CONNECTION_RESET'])
    updater.failDownload = undefined
    updater.emit('update-available', { version: '0.4.0' })
    await settle()
    assert.equal(updater.downloads, 2)
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.0' })
  })

  test('When Squirrel.Mac refuses the update, it falls back to the download page; after the person asked, the shell is told', async () => {
    const { updater, native, notes, checker } = setup('auto')
    updater.emit('update-available', { version: '0.4.0' })
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('error', new Error('Code signature did not match'))
    assert.deepEqual(checker.status, { state: 'available', version: '0.4.0' })
    assert.deepEqual(notes, ['Installing version 0.4.0 is not possible: Code signature did not match'])

    updater.emit('update-available', { version: '0.4.0' })
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    const failures: string[] = []
    checker.on('installFailed', (version, err) => failures.push(`${version}: ${err.message}`))
    assert.equal(checker.install(), true)
    native.emit('error', new Error('The app is on a read-only volume'))
    assert.deepEqual(failures, ['0.4.0: The app is on a read-only volume'])
    assert.deepEqual(checker.status, { state: 'available', version: '0.4.0' })
  })

  test('With the switch off, a new version is only offered; downloading it by hand makes it installable the same way', async () => {
    const { updater, native, checker, seen } = setup('auto', '0.3.9', false)
    assert.equal(updater.autoInstallOnAppQuit, true)
    updater.emit('update-available', { version: '0.4.0' })
    updater.emit('update-available', { version: '0.4.0' })
    await settle()
    assert.equal(updater.downloads, 0)
    assert.deepEqual(seen, [{ state: 'downloadable', version: '0.4.0' }])
    assert.equal(checker.install(), false)
    assert.equal(checker.download(), true)
    assert.equal(checker.download(), false)
    await settle()
    assert.equal(updater.downloads, 1)
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    assert.deepEqual(checker.status, { state: 'downloaded', version: '0.4.0' })
    assert.equal(updater.installs, 0)
  })

  test('Turning the switch on downloads a version already offered; turning it off stops the next downloads', async () => {
    const { updater, checker } = setup('auto', '0.3.9', false)
    const views: boolean[] = []
    checker.on('change', () => views.push(checker.automatic))
    updater.emit('update-available', { version: '0.4.0' })
    checker.setAutomatic(true)
    await settle()
    assert.equal(updater.downloads, 1)
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.0' })
    checker.setAutomatic(false)
    assert.equal(checker.automatic, false)
    updater.emit('update-available', { version: '0.4.1' })
    await settle()
    assert.equal(updater.downloads, 1)
    assert.deepEqual(checker.status, { state: 'downloadable', version: '0.4.1' })
    assert.deepEqual(views, [false, true, true, false, false])
  })

  test('A build that cannot install keeps the switch to itself: nothing to download by hand either', async () => {
    const { updater, checker } = setup('notify', '0.3.9', true)
    updater.emit('update-available', { version: '0.4.0' })
    assert.equal(checker.download(), false)
    checker.setAutomatic(true)
    await settle()
    assert.equal(updater.downloads, 0)
    assert.deepEqual(checker.view(), { state: 'available', version: '0.4.0', automatic: true, canInstall: false })
  })

  test('When the app does not quit to install, the install counts as failed', async () => {
    const updater = fakeUpdater()
    const native = new EventEmitter()
    const checker = new UpdateChecker(updater, () => undefined, { mode: 'auto', current: '0.3.9', native, installTimeoutMs: 5 })
    updater.emit('update-available', { version: '0.4.0' })
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    const failed = new Promise<string>((resolve) => checker.on('installFailed', (version, err) => resolve(`${version}: ${err.message}`)))
    assert.equal(checker.install(), true)
    assert.equal(await failed, '0.4.0: Loop Now did not quit to install the update within a minute.')
  })

  test('A failed check is only logged', async () => {
    const { updater, notes, checker } = setup('auto')
    updater.checkForUpdates = async () => {
      throw new Error('Cannot find latest-mac.yml')
    }
    await checker.check()
    assert.deepEqual(notes, ['Update check failed: Cannot find latest-mac.yml'])
  })
})

describe('Which builds update by themselves', () => {
  const signed = { developerId: true, team: 'JNDYTJC597' }
  test('Only a packaged macOS release signed with a Developer ID', () => {
    assert.deepEqual(installMode({ platform: 'darwin', packaged: true, version: '0.4.0', signature: signed }), { mode: 'auto' })
    assert.deepEqual(installMode({ platform: 'darwin', packaged: true, version: '0.4.0-beta.1', signature: signed }), { mode: 'auto' })
    assert.deepEqual(installMode({ platform: 'darwin', packaged: true, version: '0.4.0-local.1a2b3c4', signature: signed }), { mode: 'notify', reason: 'local build' })
    assert.deepEqual(installMode({ platform: 'darwin', packaged: true, version: '0.4.0', signature: { developerId: false } }), { mode: 'notify', reason: 'not signed with a Developer ID' })
    assert.deepEqual(installMode({ platform: 'darwin', packaged: true, version: '0.4.0', signature: undefined }), { mode: 'notify', reason: 'not signed with a Developer ID' })
    assert.deepEqual(installMode({ platform: 'win32', packaged: true, version: '0.4.0', signature: signed }), { mode: 'notify', reason: 'not macOS' })
    assert.deepEqual(installMode({ platform: 'darwin', packaged: false, version: '0.4.0', signature: signed }), { mode: 'notify', reason: 'not packaged' })
  })

  test('Reads the signer from codesign --display', () => {
    const developerId = [
      'Executable=/Applications/Loop Now.app/Contents/MacOS/Loop Now',
      'Identifier=io.github.ai-for-anyone.loop-now',
      'Format=app bundle with Mach-O thin (arm64)',
      'CodeDirectory v=20500 size=1234 flags=0x10000(runtime) hashes=27+7 location=embedded',
      'Signature size=9000',
      'Authority=Developer ID Application: Example Person (JNDYTJC597)',
      'Authority=Developer ID Certification Authority',
      'Authority=Apple Root CA',
      'Timestamp=1 Dec 2026 at 10:00:00',
      'Notarization Ticket=stapled',
      'TeamIdentifier=JNDYTJC597',
    ].join('\n')
    assert.deepEqual(parseCodesign(developerId), { developerId: true, team: 'JNDYTJC597' })
    const adHoc = ['Executable=/Applications/Loop Now.app/Contents/MacOS/Loop Now', 'Signature=adhoc', 'TeamIdentifier=not set'].join('\n')
    assert.deepEqual(parseCodesign(adHoc), { developerId: false })
    assert.deepEqual(parseCodesign('Authority=Apple Development: Someone (ABCDE12345)\nTeamIdentifier=ABCDE12345'), { developerId: false, team: 'ABCDE12345' })
  })
})

describe('Asking before the restart', () => {
  const en = stringsFor('en-US')
  const zh = stringsFor('zh-CN')

  test('Says how many Agents and task steps the restart interrupts, and asks only when there are some', () => {
    assert.equal(updatePrompt({ agents: 0, taskSteps: 0 }, '0.4.0', en), undefined)
    assert.equal(updatePrompt('idle', '0.4.0', en), undefined)
    const both = updatePrompt({ agents: 2, taskSteps: 1 }, '0.4.0', en)
    assert.equal(both?.message, 'Restart and update to version 0.4.0?')
    assert.match(both?.detail ?? '', /^2 Agents and 1 task step are working\. Restarting interrupts them/)
    assert.deepEqual([both?.cancel, both?.confirm], ['Cancel', 'Restart and Update'])
    assert.match(updatePrompt({ agents: 1, taskSteps: 0 }, '0.4.0', en)?.detail ?? '', /^1 Agent is working\./)
    assert.match(updatePrompt({ agents: 0, taskSteps: 3 }, '0.4.0', en)?.detail ?? '', /^3 task steps are working\./)
    assert.match(updatePrompt({ agents: 2, taskSteps: 1 }, '0.4.0', zh)?.detail ?? '', /^正在工作的有 2 个 Agent 和 1 个任务步骤，/) // check-english: zh (asserts the Chinese copy)
    assert.match(updatePrompt('unknown', '0.4.0', en)?.detail ?? '', /Could not check/)
  })

  const confirm = async (work: WorkInProgress | 'idle' | 'unknown', answer: RestartAnswer) => {
    const asked: UpdatePrompt[] = []
    const notes: string[] = []
    const go = await confirmRestart({
      version: '0.4.0',
      readWork: async () => work,
      ask: async (prompt) => {
        asked.push(prompt)
        return answer
      },
      note: (n) => notes.push(n),
      strings: en,
    })
    return { go, asked, notes }
  }

  test('With an Agent working, the person is asked, Cancel keeps everything running, and the log says what happened', async () => {
    const cancelled = await confirm({ agents: 1, taskSteps: 0 }, 'cancel')
    assert.equal(cancelled.go, false)
    assert.equal(cancelled.asked.length, 1)
    assert.match(cancelled.asked[0].detail, /^1 Agent is working\./)
    assert.deepEqual(cancelled.notes, [
      'Restart and Update for version 0.4.0: 1 Agents and 0 task steps working; asking',
      'Restart and Update for version 0.4.0: the person chose Cancel',
    ])
    const confirmed = await confirm({ agents: 1, taskSteps: 0 }, 'restart')
    assert.equal(confirmed.go, true)
    assert.equal(confirmed.notes[1], 'Restart and Update for version 0.4.0: the person chose Restart and Update')
  })

  // The console page asks (question.ts); when it cannot (the window shows no console), the shell only says so and does not restart.
  test('When the console cannot ask, nothing restarts and the log says why', async () => {
    const unasked = await confirm({ agents: 0, taskSteps: 2 }, 'cannot ask')
    assert.equal(unasked.go, false)
    assert.equal(unasked.notes[1], 'Restart and Update for version 0.4.0: the console in the window cannot ask; not restarting')
  })

  test('Nothing working restarts without a question; an unknown count asks', async () => {
    const idle = await confirm({ agents: 0, taskSteps: 0 }, 'cancel')
    assert.deepEqual([idle.go, idle.asked.length], [true, 0])
    assert.deepEqual(idle.notes, ['Restart and Update for version 0.4.0: nothing working; not asking'])
    const stopped = await confirm('idle', 'cancel')
    assert.deepEqual([stopped.go, stopped.asked.length], [true, 0])
    assert.deepEqual(stopped.notes, ['Restart and Update for version 0.4.0: the server is not running; not asking'])
    const unknown = await confirm('unknown', 'cancel')
    assert.deepEqual([unknown.go, unknown.asked.length], [false, 1])
    assert.equal(unknown.notes[0], 'Restart and Update for version 0.4.0: the server did not say what is working; asking')
  })

  test('Takes only well-formed counts from the server', () => {
    assert.deepEqual(parseWork({ agents: 2, taskSteps: 0 }), { agents: 2, taskSteps: 0 })
    assert.equal(parseWork({ agents: -1, taskSteps: 0 }), undefined)
    assert.equal(parseWork({ agents: 1 }), undefined)
    assert.equal(parseWork({ agents: 1.5, taskSteps: 0 }), undefined)
    assert.equal(parseWork(null), undefined)
  })
})

describe('The menu bar for updates', () => {
  const s = stringsFor('en-US')
  const updateItems = (update: UpdateStatus | undefined) => trayItems('running', 'http://127.0.0.1:8780', undefined, s, true, update).slice(2, -11)

  test('Download page, offered, downloading, and downloaded with Restart and Update', () => {
    assert.deepEqual(updateItems(undefined), [])
    assert.deepEqual(updateItems({ state: 'downloadable', version: '0.4.0' }), [
      { label: 'Version 0.4.0 is available', enabled: false },
      { label: 'Download and Update', enabled: true, action: 'download' },
    ])
    assert.deepEqual(updateItems({ state: 'none' }), [])
    assert.deepEqual(updateItems({ state: 'available', version: '0.4.0' }), [{ label: 'Version 0.4.0 is available — Download…', enabled: true, action: 'update' }])
    assert.deepEqual(updateItems({ state: 'downloading', version: '0.4.0' }), [{ label: 'Downloading version 0.4.0…', enabled: false }])
    assert.deepEqual(updateItems({ state: 'downloaded', version: '0.4.0' }), [
      { label: 'Version 0.4.0 downloaded — restart to update', enabled: false },
      { label: 'Restart and Update', enabled: true, action: 'install' },
    ])
  })

  test('The switch is always there, usable only when this build can install updates', () => {
    const items = (autoUpdate?: { checked: boolean; enabled: boolean }) =>
      trayItems('running', 'http://127.0.0.1:8780', undefined, s, true, undefined, undefined, autoUpdate).filter((i) => i !== 'separator' && i.action === 'autoUpdate')
    assert.deepEqual(items({ checked: true, enabled: true }), [{ label: 'Download and Install Updates Automatically', enabled: true, action: 'autoUpdate', checked: true }])
    assert.deepEqual(items({ checked: false, enabled: true }), [{ label: 'Download and Install Updates Automatically', enabled: true, action: 'autoUpdate', checked: false }])
    assert.deepEqual(items(undefined), [{ label: 'Download and Install Updates Automatically', enabled: false, action: 'autoUpdate', checked: true }])
  })
})
