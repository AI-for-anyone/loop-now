// The update flow with a fake electron-updater and a fake Squirrel.Mac: what downloads by itself, what waits for the person, and what
// the restart confirmation says.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import { AppUpdater } from 'electron-updater'
import { DownloadedUpdateHelper } from 'electron-updater/out/DownloadedUpdateHelper'
import { GenericProvider } from 'electron-updater/out/providers/GenericProvider'
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider'
import { automaticUpdates } from './settings'
import { stringsFor } from './strings'
import { trayItems } from './tray'
import {
  cachedDownload,
  chosenZip,
  confirmRestart,
  heldDownload,
  installMode,
  pendingFolder,
  parseCodesign,
  parseWork,
  UpdateChecker,
  updatePrompt,
  type FoundVersion,
  type RestartAnswer,
  type UpdatePrompt,
  type UpdateStatus,
  type Updater,
  type WorkInProgress,
} from './updates'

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

// automatic: the switch as saved; undefined (never set) leaves the checker's default.
const setup = (mode: 'auto' | 'notify', current = '0.3.9', automatic?: boolean, cached?: (found: FoundVersion) => Promise<boolean>) => {
  const updater = fakeUpdater()
  const native = new EventEmitter()
  const notes: string[] = []
  const checker = new UpdateChecker(updater, (n) => notes.push(n), { mode, current, native, automatic, cached })
  const seen: UpdateStatus[] = []
  checker.on('change', (status) => seen.push(status))
  return { updater, native, notes, checker, seen }
}

describe('Updating by itself', () => {
  test('Unless the person turned the switch on, a new version is only offered and nothing downloads until they choose Download and Update', async () => {
    const { updater, native, checker, seen } = setup('auto')
    assert.equal(checker.automatic, false)
    assert.deepEqual([updater.autoDownload, updater.autoInstallOnAppQuit], [false, true])
    updater.emit('update-available', { version: '0.4.0' })
    // The next check finds the same version: still only offered.
    updater.emit('update-available', { version: '0.4.0' })
    await settle()
    assert.equal(updater.downloads, 0)
    assert.deepEqual(seen, [{ state: 'downloadable', version: '0.4.0' }])
    assert.deepEqual(checker.view(), { state: 'downloadable', version: '0.4.0', automatic: false, canInstall: true })
    assert.equal(checker.install(), false)
    // The click downloads it once, shows the download, and then offers the restart.
    assert.equal(checker.download(), true)
    assert.equal(checker.download(), false)
    await settle()
    assert.equal(updater.downloads, 1)
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.0' })
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    assert.deepEqual(checker.status, { state: 'downloaded', version: '0.4.0' })
    assert.equal(updater.installs, 0)
    assert.equal(checker.install(), true)
    assert.equal(updater.installs, 1)
  })

  test('The switch is on only when the person turned it on', () => {
    assert.equal(automaticUpdates({}), false)
    assert.equal(automaticUpdates({ autoUpdate: false }), false)
    assert.equal(automaticUpdates({ autoUpdate: true }), true)
    assert.equal(automaticUpdates(JSON.parse('{"autoUpdate":"yes"}')), false)
  })

  test('With the switch turned on, a new version downloads in the background and waits for the person to install it', async () => {
    const { updater, native, checker, seen } = setup('auto', '0.3.9', true)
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
    const { updater, native, checker } = setup('auto', '0.3.9', true)
    updater.emit('update-available', { version: '0.4.0' })
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    assert.equal(checker.install('self'), true)
    assert.deepEqual([updater.installs, updater.autoRunAppAfterInstall], [1, false])
  })

  test('With the switch on, a newer version found after one was downloaded is downloaded in its place', async () => {
    const { updater, native, checker } = setup('auto', '0.3.9', true)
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

  // Squirrel.Mac keeps the downloaded version and installs it at the next quit anyway; the newer one is offered after the restart.
  test('With the switch off, a downloaded version stays offered for Restart and Update when a newer one turns up', async () => {
    const { updater, native, checker } = setup('auto')
    updater.emit('update-available', { version: '0.4.0' })
    checker.download()
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    updater.emit('update-available', { version: '0.4.1' })
    updater.emit('update-available', { version: '0.5.0-beta.1' })
    await settle()
    assert.equal(updater.downloads, 1)
    assert.deepEqual(checker.status, { state: 'downloaded', version: '0.4.0' })
    assert.equal(checker.download(), false)
    assert.equal(checker.install(), true)
    assert.equal(updater.installs, 1)
  })

  test('With the switch off, a download under way finishes even when a newer version turns up', async () => {
    const { updater, native, checker } = setup('auto')
    updater.emit('update-available', { version: '0.4.0' })
    checker.download()
    updater.emit('update-available', { version: '0.4.1' })
    await settle()
    assert.equal(updater.downloads, 1)
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.0' })
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    assert.deepEqual(checker.status, { state: 'downloaded', version: '0.4.0' })
  })

  test('With the switch off, a version downloaded on an earlier start is taken from the cache and offered for Restart and Update', async () => {
    const files = [{ url: 'LoopNow-0.4.0-arm64-mac.zip', sha512: 'zip-hash' }]
    const asked: FoundVersion[] = []
    const { updater, native, notes, checker } = setup('auto', '0.3.9', undefined, async (found) => {
      asked.push(found)
      return true
    })
    updater.emit('update-available', { version: '0.4.0', files })
    await settle()
    assert.deepEqual(asked, [{ version: '0.4.0', files }])
    // electron-updater takes the zip from its cache and hands it to Squirrel.Mac; nothing is fetched from the feed.
    assert.equal(updater.downloads, 1)
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.0' })
    assert.deepEqual(notes, ['Version 0.4.0 was downloaded before; handing it over again from the download cache'])
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    assert.deepEqual(checker.status, { state: 'downloaded', version: '0.4.0' })
  })

  test('With the switch off, a version not in the cache stays only offered; the cache is not asked when the switch is on', async () => {
    let asked = 0
    const notCached = setup('auto', '0.3.9', undefined, async () => {
      asked++
      return false
    })
    notCached.updater.emit('update-available', { version: '0.4.0', files: [{ url: 'LoopNow-0.4.0-arm64-mac.zip', sha512: 'zip-hash' }] })
    await settle()
    assert.equal(asked, 1)
    assert.equal(notCached.updater.downloads, 0)
    assert.deepEqual(notCached.checker.status, { state: 'downloadable', version: '0.4.0' })
    // A failed look counts as not there.
    const failing = setup('auto', '0.3.9', undefined, async () => {
      throw new Error('EACCES')
    })
    failing.updater.emit('update-available', { version: '0.4.0', files: [{ url: 'LoopNow-0.4.0-arm64-mac.zip', sha512: 'zip-hash' }] })
    await settle()
    assert.equal(failing.updater.downloads, 0)
    assert.deepEqual(failing.checker.status, { state: 'downloadable', version: '0.4.0' })
    const on = setup('auto', '0.3.9', true, async () => {
      asked++
      return true
    })
    on.updater.emit('update-available', { version: '0.4.0', files: [{ url: 'LoopNow-0.4.0-arm64-mac.zip', sha512: 'zip-hash' }] })
    await settle()
    assert.equal(asked, 1)
    assert.equal(on.updater.downloads, 1)
  })

  // electron-updater only looks in its cache folder while it has downloaded nothing in this run; afterwards it goes by what it holds in
  // memory and downloads again when that differs, so the cache is asked only before the first download of the run.
  test('With the switch off, the cache is asked only before anything was downloaded in this run', async () => {
    let asked = 0
    const files = [{ url: 'LoopNow-0.4.0-arm64-mac.zip', sha512: 'zip-hash' }]
    const { updater, native, checker } = setup('auto', '0.3.9', undefined, async () => {
      asked++
      return true
    })
    updater.emit('update-available', { version: '0.4.0', files })
    await settle()
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('error', new Error('Code signature did not match'))
    assert.deepEqual(checker.status, { state: 'available', version: '0.4.0' })
    updater.emit('update-available', { version: '0.4.0', files })
    await settle()
    assert.deepEqual([asked, updater.downloads], [1, 1])
    assert.deepEqual(checker.status, { state: 'downloadable', version: '0.4.0' })
  })

  test('A local or unsigned build only points to the download page, as before', async () => {
    const { updater, checker, seen } = setup('notify', '0.3.9', true)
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
    const stable = setup('auto', '0.3.9', true)
    stable.updater.emit('update-available', { version: '0.4.0-beta.1' })
    await settle()
    assert.equal(stable.updater.downloads, 0)
    assert.deepEqual(stable.checker.status, { state: 'available', version: '0.4.0-beta.1' })
    const beta = setup('auto', '0.4.0-beta.1', true)
    beta.updater.emit('update-available', { version: '0.4.0-beta.2' })
    await settle()
    assert.equal(beta.updater.downloads, 1)
  })

  test('A failed download can be started again by hand and is tried again at the next check', async () => {
    const { updater, notes, checker } = setup('auto', '0.3.9', true)
    updater.failDownload = new Error('net::ERR_CONNECTION_RESET')
    updater.emit('update-available', { version: '0.4.0' })
    await settle()
    assert.deepEqual(checker.status, { state: 'downloadable', version: '0.4.0', failed: true })
    assert.deepEqual(notes, ['Downloading version 0.4.0 failed: net::ERR_CONNECTION_RESET'])
    updater.failDownload = undefined
    updater.emit('update-available', { version: '0.4.0' })
    await settle()
    assert.equal(updater.downloads, 2)
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.0' })
  })

  test('With the switch off, a failed download says so and waits for the next click', async () => {
    const { updater, checker } = setup('auto')
    updater.emit('update-available', { version: '0.4.0' })
    updater.failDownload = new Error('net::ERR_CONNECTION_RESET')
    checker.download()
    await settle()
    assert.deepEqual(checker.status, { state: 'downloadable', version: '0.4.0', failed: true })
    updater.emit('update-available', { version: '0.4.0' })
    await settle()
    assert.equal(updater.downloads, 1)
    updater.failDownload = undefined
    assert.equal(checker.download(), true)
    await settle()
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.0' })
  })

  test('A download shows how far it has got, in whole percent', async () => {
    const { updater, native, checker, seen } = setup('auto')
    updater.emit('download-progress', { percent: 50 })
    updater.emit('update-available', { version: '0.4.0' })
    checker.download()
    updater.emit('download-progress', { percent: 12.7 })
    updater.emit('download-progress', { percent: 12.9 })
    updater.emit('download-progress', { percent: 100.4 })
    updater.emit('download-progress', { percent: Number.NaN })
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.0', percent: 100 })
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    updater.emit('download-progress', { percent: 30 })
    assert.deepEqual(seen, [
      { state: 'downloadable', version: '0.4.0' },
      { state: 'downloading', version: '0.4.0' },
      { state: 'downloading', version: '0.4.0', percent: 12 },
      { state: 'downloading', version: '0.4.0', percent: 100 },
      { state: 'downloaded', version: '0.4.0' },
    ])
  })

  test('When Squirrel.Mac refuses the update, it falls back to the download page; after the person asked, the shell is told', async () => {
    const { updater, native, notes, checker } = setup('auto', '0.3.9', true)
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

  test('Turning the switch on downloads a version already offered; turning it off lets a download under way finish and keeps what is downloaded', async () => {
    const { updater, native, checker } = setup('auto')
    const views: boolean[] = []
    checker.on('change', () => views.push(checker.automatic))
    updater.emit('update-available', { version: '0.4.0' })
    checker.setAutomatic(true)
    await settle()
    assert.equal(updater.downloads, 1)
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.0' })
    checker.setAutomatic(false)
    assert.equal(checker.automatic, false)
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.0' })
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    checker.setAutomatic(true)
    checker.setAutomatic(false)
    assert.deepEqual(checker.status, { state: 'downloaded', version: '0.4.0' })
    assert.equal(updater.downloads, 1)
    assert.deepEqual(views, [false, true, true, false, false, true, false])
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
    const checker = new UpdateChecker(updater, () => undefined, { mode: 'auto', current: '0.3.9', native, installTimeoutMs: 5, automatic: true })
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

describe('When it checks', () => {
  const minute = 60_000

  // A started checker on a clock the test moves (after). Each check finds the version given, if any; back: the person comes back.
  const started = (t: TestContext, version?: string, automatic?: boolean) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
    const all = setup('auto', '0.3.9', automatic)
    all.updater.checkForUpdates = async () => {
      all.updater.checks++
      if (version) all.updater.emit('update-available', { version })
    }
    all.checker.start()
    const after = async (ms: number) => {
      t.mock.timers.tick(ms)
      await settle()
    }
    const back = async () => {
      all.checker.checkOnReturn()
      await settle()
    }
    return { ...all, after, back }
  }

  test('Ten seconds after start and then every hour', async (t) => {
    const { updater, after } = started(t)
    await after(9_999)
    assert.equal(updater.checks, 0)
    await after(1)
    assert.equal(updater.checks, 1)
    await after(60 * minute - 10_001)
    assert.equal(updater.checks, 1)
    await after(1)
    assert.equal(updater.checks, 2)
    await after(60 * minute)
    assert.equal(updater.checks, 3)
  })

  test('When the person comes back, unless a check got an answer in the last ten minutes', async (t) => {
    const { updater, after, back } = started(t)
    // The first check is about to come.
    await back()
    assert.equal(updater.checks, 0)
    await after(10_000)
    await back()
    await after(10 * minute)
    await back()
    assert.equal(updater.checks, 1)
    await after(1)
    await back()
    assert.equal(updater.checks, 2)
    await back()
    assert.equal(updater.checks, 2)
  })

  test('A check that failed does not count: the next return tries again', async (t) => {
    const { updater, after, back } = started(t)
    const online = updater.checkForUpdates
    updater.checkForUpdates = async () => {
      updater.checks++
      throw new Error('net::ERR_INTERNET_DISCONNECTED')
    }
    await after(10_000)
    await back()
    await back()
    assert.equal(updater.checks, 3)
    updater.checkForUpdates = online
    await back()
    await back()
    assert.equal(updater.checks, 4)
  })

  test('Not while another check is still running', async (t) => {
    const { updater, after, back } = started(t)
    let answer: (() => void) | undefined
    updater.checkForUpdates = () => {
      updater.checks++
      return new Promise<void>((resolve) => (answer = resolve))
    }
    await after(10_000)
    await after(30 * minute)
    await back()
    assert.equal(updater.checks, 1)
    answer?.()
    await settle()
    await after(10 * minute + 1)
    await back()
    assert.equal(updater.checks, 2)
  })

  test('Not while a version downloads', async (t) => {
    const { updater, native, checker, after, back } = started(t, '0.4.0')
    await after(10_000)
    checker.download()
    await after(30 * minute)
    await back()
    assert.equal(updater.checks, 1)
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    await back()
    assert.equal(updater.checks, 2)
  })

  test('Checking again leaves an offer, its failed download, a download under way and a downloaded version as they are', async (t) => {
    const { updater, native, checker, seen, after, back } = started(t, '0.4.0')
    const checkAgain = async (by: () => Promise<void>) => {
      const [checks, changes, downloads] = [updater.checks, seen.length, updater.downloads]
      const status = checker.status
      await by()
      assert.equal(updater.checks, checks + 1)
      assert.deepEqual([checker.status, seen.length, updater.downloads], [status, changes, downloads])
    }
    const later = async () => {
      await after(11 * minute)
      await back()
    }
    await after(10_000)
    assert.deepEqual(checker.status, { state: 'downloadable', version: '0.4.0' })
    await checkAgain(later)
    updater.failDownload = new Error('net::ERR_CONNECTION_RESET')
    checker.download()
    await settle()
    assert.deepEqual(checker.status, { state: 'downloadable', version: '0.4.0', failed: true })
    await checkAgain(later)
    updater.failDownload = undefined
    checker.download()
    updater.emit('download-progress', { percent: 40 })
    assert.deepEqual(checker.status, { state: 'downloading', version: '0.4.0', percent: 40 })
    await checkAgain(() => after(60 * minute - 22 * minute - 10_000))
    updater.emit('update-downloaded', { version: '0.4.0' })
    native.emit('update-downloaded')
    assert.deepEqual(checker.status, { state: 'downloaded', version: '0.4.0' })
    await checkAgain(later)
  })

  test('A newer version takes the place of the one offered', async (t) => {
    const { updater, checker, after, back } = started(t, '0.4.0')
    await after(10_000)
    updater.checkForUpdates = async () => {
      updater.emit('update-available', { version: '0.5.0' })
    }
    await after(11 * minute)
    await back()
    assert.deepEqual(checker.status, { state: 'downloadable', version: '0.5.0' })
  })

  test('A version Squirrel.Mac refused is not handed over again each time the person comes back, only by the hourly check', async (t) => {
    const { updater, native, checker, after, back } = started(t, '0.4.0', true)
    await after(10_000)
    native.emit('error', new Error('Code signature did not match'))
    assert.deepEqual(checker.status, { state: 'available', version: '0.4.0' })
    await after(11 * minute)
    await back()
    assert.equal(updater.downloads, 1)
    await after(49 * minute)
    assert.equal(updater.downloads, 2)
  })

  test('Never before it was started', async () => {
    const { updater, checker } = setup('auto')
    checker.checkOnReturn()
    await settle()
    assert.equal(updater.checks, 0)
  })
})

// electron-updater keeps a finished download in its cache folder's pending/ with update-info.json naming the file and its SHA-512.
describe('A download kept from an earlier start', () => {
  const zip = Buffer.from('the zip of version 0.4.0')
  const sha512 = createHash('sha512').update(zip).digest('base64')
  const chosen = { url: 'LoopNow-0.4.0-arm64-mac.zip', sha512 }
  // content null: no zip in the folder.
  const pending = (info: unknown, content: Buffer | null) => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-now-updates-'))
    mkdirSync(join(dir, 'pending'))
    if (info !== undefined) writeFileSync(join(dir, 'pending', 'update-info.json'), typeof info === 'string' ? info : JSON.stringify(info))
    if (content !== null) writeFileSync(join(dir, 'pending', 'LoopNow-0.4.0-arm64-mac.zip'), content)
    return { dir: join(dir, 'pending'), done: () => rmSync(dir, { recursive: true, force: true }) }
  }

  // electron-updater as it runs in the app, with its own cache folder (from app-update.yml) and the version it found (its GenericProvider
  // reading a latest-mac.yml): the update it found is set the way its doCheckForUpdates sets it, because checking needs Electron's network.
  const realUpdater = (root: string, files: { url: string; sha512: string }[], version = '0.4.0') => {
    writeFileSync(join(root, 'app-update.yml'), 'provider: generic\nurl: http://127.0.0.1:9/feed\nupdaterCacheDirName: loop-now-desktop-updater\n')
    const app = {
      version: '0.3.9',
      name: 'Loop Now',
      isPackaged: true,
      appUpdateConfigPath: join(root, 'app-update.yml'),
      userDataPath: join(root, 'userData'),
      baseCachePath: join(root, 'Caches'),
      whenReady: async () => undefined,
      quit: () => undefined,
      relaunch: () => undefined,
      onQuit: () => undefined,
    }
    const updater = new (AppUpdater as unknown as new (options: null, app: unknown) => AppUpdater)(null, app)
    const provider = new GenericProvider({ provider: 'generic', url: 'http://127.0.0.1:9/feed' }, updater, {
      isUseMultipleRangeRequest: true,
      platform: 'darwin',
      executor: null as unknown as ProviderRuntimeOptions['executor'],
    })
    const info = { version, files, path: files[0].url, sha512: files[0].sha512, releaseDate: '2026-12-08T00:00:00.000Z' }
    Object.assign(updater, { updateInfoAndProvider: { info, provider } })
    return { updater, info, provider, cacheDir: join(root, 'Caches', 'loop-now-desktop-updater') }
  }

  // electron-updater's own code: where AppUpdater keeps a download, how DownloadedUpdateHelper saves a finished one, and that a later
  // start takes that file instead of downloading it.
  test('Agrees with electron-updater on where a download is kept and which one it takes from there without downloading', async () => {
    const root = mkdtempSync(join(tmpdir(), 'loop-now-updater-'))
    try {
      const files = [chosen, { url: 'LoopNow-0.4.0-arm64.dmg', sha512: 'dmg-hash' }]
      const { updater, info, cacheDir } = realUpdater(root, files)
      const folder = await pendingFolder(updater)
      assert.equal(folder, join(cacheDir, 'pending'))
      await assert.rejects(pendingFolder({}), /no getOrCreateDownloadHelper/)

      const file = join(folder, 'LoopNow-0.4.0-arm64-mac.zip')
      mkdirSync(folder, { recursive: true })
      writeFileSync(file, zip)
      const fileInfo = { url: new URL('http://127.0.0.1:9/feed/LoopNow-0.4.0-arm64-mac.zip'), info: chosen }
      assert.equal(await heldDownload(folder, chosen), false)
      assert.equal(await cachedDownload(updater, '0.4.0', true), false)
      await new DownloadedUpdateHelper(cacheDir).setDownloadedFile(file, null, info, fileInfo, 'LoopNow-0.4.0-arm64-mac.zip', true)
      assert.equal(await heldDownload(folder, chosen), true)
      assert.equal(await cachedDownload(updater, '0.4.0', true), true)
      // Only for the version electron-updater has found.
      assert.equal(await cachedDownload(updater, '0.4.1', true), false)
      const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined }
      assert.equal(await new DownloadedUpdateHelper(cacheDir).validateDownloadedPath(file, info, fileInfo, quiet), file)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  // Verify found it: with two zips listed and the cache holding the universal one, an arm64 Mac downloaded the arm64 zip without a click.
  test('With an arm64 and a universal zip listed, only the zip electron-updater downloads on this Mac counts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'loop-now-updater-'))
    try {
      const universal = { url: 'update-universal.zip', sha512 }
      const arm64 = { url: 'update-arm64.zip', sha512: 'arm64-hash' }
      for (const files of [
        [arm64, universal],
        [universal, arm64],
      ]) {
        const { updater, cacheDir } = realUpdater(root, files)
        assert.deepEqual(chosenZip(updater, '0.4.0', true), arm64)
        assert.deepEqual(chosenZip(updater, '0.4.0', false), universal)
        const folder = join(cacheDir, 'pending')
        mkdirSync(folder, { recursive: true })
        writeFileSync(join(folder, 'update-universal.zip'), zip)
        writeFileSync(join(folder, 'update-info.json'), JSON.stringify({ fileName: 'update-universal.zip', sha512 }))
        assert.equal(await cachedDownload(updater, '0.4.0', true), false)
        assert.equal(await cachedDownload(updater, '0.4.0', false), true)
        rmSync(join(root, 'Caches'), { recursive: true, force: true })
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('Without a version found by electron-updater, or a zip among its files, nothing counts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'loop-now-updater-'))
    try {
      assert.equal(chosenZip({}, '0.4.0', true), undefined)
      assert.equal(chosenZip(null, '0.4.0', true), undefined)
      const dmgOnly = realUpdater(root, [{ url: 'LoopNow-0.4.0-arm64.dmg', sha512: 'dmg-hash' }])
      assert.equal(chosenZip(dmgOnly.updater, '0.4.0', true), undefined)
      const broken = { updateInfoAndProvider: { info: { version: '0.4.0' }, provider: { resolveFiles: () => [] } } }
      assert.equal(chosenZip(broken, '0.4.0', true), undefined)
      assert.equal(await cachedDownload(broken, '0.4.0', true), false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('Counts only when the saved zip is the chosen one and its content still has that hash', async () => {
    const cases: [string, unknown, Buffer | null, boolean][] = [
      ['the same zip', { fileName: 'LoopNow-0.4.0-arm64-mac.zip', sha512 }, zip, true],
      ['no update-info.json', undefined, zip, false],
      ['unreadable update-info.json', '{', zip, false],
      ['another version', { fileName: 'LoopNow-0.4.0-arm64-mac.zip', sha512: 'other-hash' }, zip, false],
      ['the zip is gone', { fileName: 'LoopNow-0.4.0-arm64-mac.zip', sha512 }, null, false],
      ['the zip was cut short', { fileName: 'LoopNow-0.4.0-arm64-mac.zip', sha512 }, zip.subarray(0, 5), false],
      ['a name outside the folder', { fileName: '../LoopNow-0.4.0-arm64-mac.zip', sha512 }, zip, false],
    ]
    for (const [name, info, content, want] of cases) {
      const folder = pending(info, content)
      try {
        assert.equal(await heldDownload(folder.dir, chosen), want, name)
      } finally {
        folder.done()
      }
    }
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
    assert.deepEqual(items(undefined), [{ label: 'Download and Install Updates Automatically', enabled: false, action: 'autoUpdate', checked: false }])
  })
})
