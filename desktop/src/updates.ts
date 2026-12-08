import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { PlatformId } from './platform'
import type { PageQuestion } from './question'
import type { Strings } from './strings'

// The parts of electron-updater in use; unit tests swap in a fake.
export type Updater = {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowPrerelease: boolean
  allowDowngrade: boolean
  channel: string | null
  autoRunAppAfterInstall: boolean
  logger: { info: (message?: unknown) => void; warn: (message?: unknown) => void; error: (message?: unknown) => void; debug?: (message: string) => void } | null
  on(event: 'update-available' | 'update-downloaded', listener: (info: FoundVersion) => void): unknown
  on(event: 'download-progress', listener: (progress: { percent: number }) => void): unknown
  checkForUpdates(): Promise<unknown>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(): void
}

// Electron's own autoUpdater, which is Squirrel.Mac: electron-updater hands it the downloaded zip, and it says when the update is staged
// (checked against the running app's signature and unpacked, ready to swap in when the app quits) or why it is not.
export type NativeUpdater = {
  on(event: 'update-downloaded', listener: () => void): unknown
  on(event: 'error', listener: (err: Error) => void): unknown
}

// A version the update check found (electron-updater's UpdateInfo): its number and its files, each with the SHA-512 of its content.
export type UpdateFile = { url: string; sha512: string }
export type FoundVersion = { version: string; files?: readonly UpdateFile[] }

// What the shell knows about a newer version: none; available (only the download page, see InstallMode); downloadable (this build could
// install it, but the switch for automatic updates is off or a download failed, which failed says: "Download and Update" fetches it);
// downloading in the background (percent: how far, in whole percent, once electron-updater has said); downloaded (staged, installs on
// "Restart and Update" or at the next quit).
export type UpdateStatus =
  | { state: 'none' }
  | { state: 'available'; version: string }
  | { state: 'downloadable'; version: string; failed?: true }
  | { state: 'downloading'; version: string; percent?: number }
  | { state: 'downloaded'; version: string }

// What the menu bar and the console show: the status, the switch "Download and install updates automatically" (saved in the shell's
// settings, off unless the person turned it on), and whether this build can install updates at all (InstallMode auto).
export type UpdateView = UpdateStatus & { automatic: boolean; canInstall: boolean }

// auto: download in the background and install on the person's word or at the next quit; notify: only point to the download page.
export type InstallMode = 'auto' | 'notify'

export const checkDelayMs = 10_000
export const checkIntervalMs = 6 * 60 * 60_000

export const releasePage = (version: string) => `https://github.com/AI-for-anyone/loop-now/releases/tag/v${version}`

const prerelease = (version: string) => version.includes('-')

// Squirrel.Mac installs an update only when it is signed like the running app, and it checks that against the app's designated
// requirement: an ad-hoc signature names only its own code hash, so no other build can ever satisfy it. So only a packaged macOS app
// signed with a Developer ID updates itself; local builds (version x.y.z-local.<sha>, which also find no releases on their channel) keep
// the notice too, as do Windows (unsigned) and development.
export function installMode(o: {
  platform: PlatformId
  packaged: boolean
  version: string
  signature: CodeSignature | undefined
}): { mode: 'auto' } | { mode: 'notify'; reason: string } {
  if (o.platform !== 'darwin') return { mode: 'notify', reason: 'not macOS' }
  if (!o.packaged) return { mode: 'notify', reason: 'not packaged' }
  if (/-local(\.|$)/.test(o.version)) return { mode: 'notify', reason: 'local build' }
  if (!o.signature?.developerId) return { mode: 'notify', reason: 'not signed with a Developer ID' }
  return { mode: 'auto' }
}

export type CodeSignature = { developerId: boolean; team?: string }

// Reads codesign --display --verbose=2 (which writes to stderr): signed with a Developer ID when the leaf authority is a "Developer ID
// Application" certificate; ad-hoc signatures have no authority and "TeamIdentifier=not set".
export function parseCodesign(output: string): CodeSignature {
  const lines = output.split('\n').map((line) => line.trim())
  const leaf = lines.find((line) => line.startsWith('Authority='))
  const team = lines.find((line) => line.startsWith('TeamIdentifier='))?.slice('TeamIdentifier='.length)
  return {
    developerId: leaf?.startsWith('Authority=Developer ID Application:') ?? false,
    ...(team && team !== 'not set' ? { team } : {}),
  }
}

// The signature of the app bundle the shell runs from; undefined when codesign cannot read it.
export function readSignature(bundle: string): Promise<CodeSignature | undefined> {
  return new Promise((resolve) => {
    execFile('/usr/bin/codesign', ['--display', '--verbose=2', bundle], { timeout: 10_000 }, (err, stdout, stderr) =>
      resolve(err ? undefined : parseCodesign(`${stdout}\n${stderr}`)),
    )
  })
}

// Updates from GitHub Releases, stable and pre-release: checks 10 seconds after start and then every 6 hours. In auto mode a new version
// is offered, and downloads only when the person chooses "Download and Update" (download), or by itself in the background when the
// person turned the switch for automatic updates on; it is then handed to Squirrel.Mac and installs only when the person chooses "Restart
// and Update" (install) or when the app next quits, and the shell never restarts by itself. Nothing downloaded is dropped: with the
// switch off, a version downloaded (or being downloaded) stays offered for "Restart and Update" when a newer one turns up (that one is
// offered after the restart), and one downloaded on an earlier start is taken from electron-updater's cache without fetching it again
// (cached). Turning the switch off stops the next downloads; one already under way finishes. An installed release never takes a
// pre-release by itself (it only points to its download page). In notify mode, and when Squirrel.Mac refuses an update, the menu bar
// points to the download page. No checks in development mode (the caller decides whether to call start).
export class UpdateChecker extends EventEmitter<{ change: [UpdateStatus]; installFailed: [version: string, err: Error] }> {
  status: UpdateStatus = { state: 'none' }
  private readonly timers: NodeJS.Timeout[] = []
  private readonly mode: InstallMode
  private readonly current: string
  private auto: boolean
  // The version electron-updater has downloaded and handed to Squirrel.Mac, which has not said yet whether it took it.
  private handedOver: string | undefined
  // The version being installed after the person asked; a Squirrel error then means the restart did not happen.
  private installing: string | undefined
  private installTimer: NodeJS.Timeout | undefined
  private readonly installTimeoutMs: number
  // Whether electron-updater still holds a found version's download from an earlier start (heldDownload).
  private readonly cached: ((found: FoundVersion) => Promise<boolean>) | undefined

  // automatic: the switch, off unless given.
  constructor(
    private readonly updater: Updater,
    private readonly note: (text: string) => void,
    o: {
      mode: InstallMode
      current: string
      native?: NativeUpdater
      installTimeoutMs?: number
      automatic?: boolean
      cached?: (found: FoundVersion) => Promise<boolean>
    } = { mode: 'notify', current: '0.0.0' },
  ) {
    super()
    this.mode = o.mode
    this.current = o.current
    this.auto = o.automatic ?? false
    this.cached = o.cached
    this.installTimeoutMs = o.installTimeoutMs ?? 60_000
    // The shell starts downloads itself (see found), so it can leave pre-releases to the download page.
    updater.autoDownload = false
    // Squirrel.Mac takes the update as soon as it is downloaded and swaps it in when the app quits; electron-updater only hands it over
    // with this set.
    updater.autoInstallOnAppQuit = o.mode === 'auto'
    // Allow pre-releases and set no channel: with a channel set, electron-updater's GitHub provider only accepts tags whose pre-release part
    // equals the channel name ('dev' only accepts v0.2.0-dev.N, 'latest' accepts none at all), so both the stable v0.2.0 and v0.2.0-rc.N
    // get skipped. With no channel, an installed stable release takes the newest one in Releases, stable or pre-release alike; when the
    // installed version is a pre-release, the channel comes from its version number:
    // an installed rc only accepts rc tags, an installed beta or alpha also accepts stable releases.
    updater.allowPrerelease = true
    // Only newer versions.
    updater.allowDowngrade = false
    const log = (message?: unknown) => note(`Updater: ${String(message)}`)
    updater.logger = { info: log, warn: log, error: log, debug: () => undefined }
    updater.on('update-available', (info) => this.found(info))
    updater.on('download-progress', (progress) => this.progressed(progress.percent))
    updater.on('update-downloaded', (info) => {
      if (this.mode === 'auto') this.handedOver = info.version
    })
    o.native?.on('update-downloaded', () => {
      if (this.handedOver === undefined) return
      this.set({ state: 'downloaded', version: this.handedOver })
    })
    o.native?.on('error', (err) => this.refused(err))
  }

  private set(status: UpdateStatus): void {
    if (JSON.stringify(status) === JSON.stringify(this.status)) return
    this.status = status
    this.emit('change', status)
  }

  get automatic(): boolean {
    return this.auto
  }

  view(): UpdateView {
    return { ...this.status, automatic: this.auto, canInstall: this.mode === 'auto' }
  }

  // The switch "Download and install updates automatically" (the caller saves it). Turning it on downloads a version already offered.
  setAutomatic(on: boolean): void {
    if (on === this.auto) return
    this.auto = on
    this.emit('change', this.status)
    if (on && this.status.state === 'downloadable') this.fetch(this.status.version)
  }

  // "Download and Update": downloads the version offered; false when there is none or this build cannot install it.
  download(): boolean {
    if (this.mode !== 'auto' || this.status.state !== 'downloadable') return false
    this.fetch(this.status.version)
    return true
  }

  private found(found: FoundVersion): void {
    const version = found.version
    const s = this.status
    if ((s.state === 'downloading' || s.state === 'downloaded' || (s.state === 'downloadable' && !this.auto)) && s.version === version) return
    // With the switch off, a version downloaded or being downloaded stays: "Restart and Update" installs it (Squirrel.Mac installs it at the
    // next quit anyway), and the newer one is offered after the restart.
    if (!this.auto && (s.state === 'downloading' || s.state === 'downloaded')) return
    if (this.mode === 'notify' || (!prerelease(this.current) && prerelease(version))) {
      this.set({ state: 'available', version })
      return
    }
    if (this.auto) {
      this.fetch(version)
      return
    }
    this.set({ state: 'downloadable', version })
    void this.reuse(found)
  }

  // A version offered with the switch off that was downloaded on an earlier start: handing it over again takes the zip from
  // electron-updater's cache and fetches nothing, so it is offered for "Restart and Update" instead of "Download and Update".
  private async reuse(found: FoundVersion): Promise<void> {
    if (!this.cached || !found.files?.length) return
    let held = false
    try {
      held = await this.cached(found)
    } catch (err) {
      this.note(`Looking for version ${found.version} in the download cache failed: ${(err as Error).message}`)
    }
    const s = this.status
    if (!held || s.state !== 'downloadable' || s.version !== found.version) return
    this.note(`Version ${found.version} was downloaded before; handing it over again from the download cache`)
    this.fetch(found.version)
  }

  private fetch(version: string): void {
    this.handedOver = undefined
    this.set({ state: 'downloading', version })
    this.updater.downloadUpdate().catch((err: Error) => {
      if (this.status.state !== 'downloading' || this.status.version !== version) return
      this.note(`Downloading version ${version} failed: ${err.message}`)
      this.set({ state: 'downloadable', version, failed: true })
    })
  }

  // electron-updater's progress (about once a second); only a new whole percent changes the status.
  private progressed(percent: number): void {
    const s = this.status
    if (s.state !== 'downloading' || !Number.isFinite(percent)) return
    this.set({ ...s, percent: Math.min(100, Math.max(0, Math.floor(percent))) })
  }

  // Squirrel.Mac refused the update (for example its signature does not match this app's) or could not install it.
  private refused(err: Error): void {
    const s = this.status
    if (s.state === 'none') return
    const version = this.installing ?? s.version
    this.handedOver = undefined
    if (this.installing) {
      this.installing = undefined
      clearTimeout(this.installTimer)
      this.note(`Installing version ${version} failed: ${err.message}`)
      this.set({ state: 'available', version })
      this.emit('installFailed', version, err)
      return
    }
    this.note(`Installing version ${version} is not possible: ${err.message}`)
    this.set({ state: 'available', version })
  }

  // Installs the downloaded version now: the app quits (the caller has already stopped the server), Squirrel.Mac swaps the new version in
  // and opens it, unless reopen is 'self' (the caller has started startRelauncher, see relaunch.ts). Returns false when there is nothing to
  // install. When the app has not quit within a minute, the install counts as failed, so the caller can start the server again.
  install(reopen: 'squirrel' | 'self' = 'squirrel'): boolean {
    if (this.status.state !== 'downloaded') return false
    this.updater.autoRunAppAfterInstall = reopen === 'squirrel'
    this.installing = this.status.version
    this.installTimer = setTimeout(() => this.refused(new Error('Loop Now did not quit to install the update within a minute.')), this.installTimeoutMs)
    this.installTimer.unref()
    this.updater.quitAndInstall()
    return true
  }

  start(): void {
    this.timers.push(
      setTimeout(() => void this.check(), checkDelayMs),
      setInterval(() => void this.check(), checkIntervalMs),
    )
  }

  async check(): Promise<void> {
    try {
      await this.updater.checkForUpdates()
    } catch (err) {
      this.note(`Update check failed: ${(err as Error).message}`)
    }
  }
}

// Whether electron-updater's folder for a downloaded update (pendingDir, see pendingFolder) still holds one of these files from an earlier
// start: its update-info.json names a zip with the SHA-512 of one of the files, and the zip there still has that content. Asked to
// download that version, electron-updater then takes the zip from there and fetches nothing (AppUpdater.executeDownload).
export async function heldDownload(pendingDir: string, files: readonly UpdateFile[]): Promise<boolean> {
  try {
    const saved: unknown = JSON.parse(await readFile(join(pendingDir, 'update-info.json'), 'utf8'))
    if (!saved || typeof saved !== 'object') return false
    const { fileName, sha512 } = saved as Record<string, unknown>
    if (typeof fileName !== 'string' || typeof sha512 !== 'string' || fileName !== basename(fileName)) return false
    if (!files.some((file) => file.sha512 === sha512 && /\.zip$/i.test(file.url))) return false
    return (await hashFile(join(pendingDir, fileName))) === sha512
  } catch {
    return false
  }
}

// The SHA-512 of a file's content in base64, as electron-updater writes it.
const hashFile = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const hash = createHash('sha512')
    createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('base64')))
  })

// electron-updater's folder for a downloaded update: <cache>/<updaterCacheDirName from app-update.yml>/pending. It comes from its own
// AppUpdater.getOrCreateDownloadHelper, which its types keep protected; throws when that is not there.
export async function pendingFolder(updater: unknown): Promise<string> {
  const helper = updater as { getOrCreateDownloadHelper?: () => Promise<{ cacheDirForPendingUpdate?: unknown }> }
  if (typeof helper.getOrCreateDownloadHelper !== 'function') throw new Error('electron-updater has no getOrCreateDownloadHelper')
  const folder = (await helper.getOrCreateDownloadHelper()).cacheDirForPendingUpdate
  if (typeof folder !== 'string') throw new Error('electron-updater did not name its download folder')
  return folder
}

// What a restart would interrupt, from the server's GET /api/v1/work-in-progress.
export type WorkInProgress = { agents: number; taskSteps: number }

const count = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0

export function parseWork(value: unknown): WorkInProgress | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as Record<string, unknown>
  return count(v.agents) && count(v.taskSteps) ? { agents: v.agents as number, taskSteps: v.taskSteps as number } : undefined
}

// Reads the counts from the server at url; undefined when it does not answer properly.
export async function readWork(url: string): Promise<WorkInProgress | undefined> {
  try {
    const response = await fetch(new URL('/api/v1/work-in-progress', url), { signal: AbortSignal.timeout(3_000) })
    return response.ok ? parseWork(await response.json()) : undefined
  } catch {
    return undefined
  }
}

// The question before "Restart and Update", asked by the console page in the window (question.ts).
export type UpdatePrompt = PageQuestion

// How many Agents and task steps the restart interrupts. No question when nothing is working (idle: no server running); a general one
// when the server could not say (unknown).
export function updatePrompt(work: WorkInProgress | 'idle' | 'unknown', version: string, s: Strings): UpdatePrompt | undefined {
  if (work === 'idle' || (work !== 'unknown' && work.agents === 0 && work.taskSteps === 0)) return undefined
  return {
    message: s.update.confirmTitle(version),
    detail: work === 'unknown' ? s.update.unknownWork : s.update.busy(work.agents, work.taskSteps),
    cancel: s.update.cancel,
    confirm: s.update.confirm,
  }
}

// What came of the question: restart only after a click on "Restart and Update"; cannot ask: no console page in the window to ask in
// (the shell then only says so).
export type RestartAnswer = 'restart' | 'cancel' | 'cannot ask'

// Decides whether "Restart and Update" goes ahead: reads what is working, asks the person when anything is, and writes the counts and the
// answer to the shell log.
export async function confirmRestart(o: {
  version: string
  readWork: () => Promise<WorkInProgress | 'idle' | 'unknown'>
  ask: (prompt: UpdatePrompt) => Promise<RestartAnswer>
  note: (text: string) => void
  strings: Strings
}): Promise<boolean> {
  const at = `Restart and Update for version ${o.version}`
  const work = await o.readWork()
  const prompt = updatePrompt(work, o.version, o.strings)
  if (work === 'idle') o.note(`${at}: the server is not running; not asking`)
  else if (work === 'unknown') o.note(`${at}: the server did not say what is working; asking`)
  else if (!prompt) o.note(`${at}: nothing working; not asking`)
  else o.note(`${at}: ${work.agents} Agents and ${work.taskSteps} task steps working; asking`)
  if (!prompt) return true
  const answer = await o.ask(prompt)
  if (answer === 'cannot ask') o.note(`${at}: the console in the window cannot ask; not restarting`)
  else o.note(`${at}: the person chose ${answer === 'restart' ? 'Restart and Update' : 'Cancel'}`)
  return answer === 'restart'
}
