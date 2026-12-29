// Loop Now desktop shell: launches and supervises loop-server, the window loads the console it serves on the same port, and the menu bar
// icon shows the state.
// The shell is only a shell; it contains no business logic.
import {
  app,
  autoUpdater as squirrel,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  powerMonitor,
  session,
  shell,
  systemPreferences,
  type BrowserWindow,
  type WebContents,
} from 'electron'
import { autoUpdater } from 'electron-updater'
import type { ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { nativeThemeSource, resolveWindowAppearance } from './appearance'
import { Badge } from './badge'
import { parseAppearance, type DesktopAppearance } from './bridge'
import { confirmChannel, confirmHandler } from './confirm'
import { handlePathPicker } from './dialogs'
import { RotatingLog } from './log'
import { setAppMenu } from './menu'
import { handleNotifications } from './notifications'
import { choosePort, portOf } from './port'
import {
  addToUserPath,
  cliInstallChannel,
  cliInstallHandler,
  cliStatusChannel,
  cliStatusHandler,
  installLink,
  installLinkDirect,
  linkState,
  readCliStatus,
  readUserPath,
  resolveCliLocation,
  userPathHas,
  type CliDialogMessage,
} from './cli'
import { externalCertPath, loopctlConfigCommand } from './external'
import { gitUsable, installGit } from './git'
import { current as platform, serverBinary } from './platform'
import { defaultProfile, overridesFromFile, profileArg, profileFromFile, profileSummary, resolveProfile, serverEnv, type Profile } from './profile'
import { PageQuestions, questionAnswerChannel, questionListeningChannel } from './question'
import { relaunchArgs, startRelauncher } from './relaunch'
import { readyTimeoutMs, ServerProcess, type ServerState, type StartFailure } from './server'
import { automaticUpdates, SettingsFile } from './settings'
import { errorText, strings } from './strings'
import { StatusTray } from './tray'
import { arm64Mac, cachedDownload, confirmRestart, installMode, readSignature, readWork, releasePage, UpdateChecker, type UpdateStatus, type UpdateView } from './updates'
import { MainWindow, type StatusView } from './window'

// The profile has to be settled before the app is ready: userData decides where settings, browser storage and the single-instance lock live.
// The packaged app uses the default profile when nothing is chosen; in development one must be chosen explicitly, because the default profile
// in development is the very one the installed app itself uses. desktop.json can also specify directories for a profile.
let profile: Profile | undefined
// Shown on the status page once the language is known (a LocalizedError from profile.ts, or a system error such as mkdir failing).
let profileError: Error | undefined
const desktopFile = join(app.getPath('userData'), 'desktop.json')
const chosen = profileArg(process.argv, process.env) ?? profileFromFile(desktopFile)
const requested = chosen ?? (app.isPackaged ? defaultProfile : undefined)
if (requested !== undefined) {
  try {
    profile = resolveProfile(requested, undefined, overridesFromFile(desktopFile, requested))
    mkdirSync(profile.shellDir, { recursive: true })
    app.setPath('userData', profile.shellDir)
  } catch (err) {
    profileError = err as Error
  }
}

// The console asks for the update state and gets every change (see preload.ts), and asks for "Restart and Update".
const updateStatusChannel = 'loop-now:update-status'
const updateInstallChannel = 'loop-now:update-install'
const updateDownloadChannel = 'loop-now:update-download'
const updateAutomaticChannel = 'loop-now:update-automatic'

// Background start (--hidden): only the menu bar icon appears, with no window and no Dock icon; the window shows only once the user opens it
// from the menu bar or the Dock, or opens the app again.
const background = process.argv.includes('--hidden')

if (!app.requestSingleInstanceLock()) app.quit()
else run()

function run(): void {
  const userData = app.getPath('userData')
  const logDir = profile?.logDir ?? app.getPath('logs')
  const shellLog = new RotatingLog(join(logDir, 'shell.log'))
  const serverLog = new RotatingLog(join(logDir, 'server.log'))
  const settings = new SettingsFile(join(userData, 'settings.json'))
  const externalTLSDir = join(userData, 'tls')
  const note = (text: string) => shellLog.line(text)
  // The first line of every start: which profile is used and the three directories handed to the server. An unusable profile is logged with
  // the error's message, which is English (this runs before the app is ready, when the UI language is not known yet).
  const which = profile ? profileSummary(profile) : profileError ? `profile unusable (${profileError.message})` : 'no profile chosen'
  note(`Shell started: ${which}; Electron ${process.versions.electron}${background ? ', background start' : ''}`)

  let quitting = false // quit confirmed: closing the window no longer just hides it
  let confirming = false

  // When packaged, the server is under server/ in the app resources; in development LOOP_NOW_DESKTOP_SERVER points to it (the server starts
  // with its own directory as cwd, so the path is made absolute).
  const devBin = process.env.LOOP_NOW_DESKTOP_SERVER
  const bin = app.isPackaged ? join(process.resourcesPath, 'server', serverBinary(platform)) : devBin ? resolve(devBin) : undefined
  const cliLocation = resolveCliLocation({
    packaged: app.isPackaged,
    platform,
    resourcesPath: process.resourcesPath,
    serverBin: bin,
    env: process.env,
  })
  const inApplications = () => (platform === 'darwin' ? app.isInApplicationsFolder() : true)
  // Cases where the server cannot be started (called after the app is ready, because the language is only known then). A missing profile
  // only happens in development when none was chosen.
  const blocked = (): StatusView | undefined => {
    const s = strings().page
    if (profileError) return { title: s.badProfileTitle, body: errorText(profileError, strings()) }
    if (!bin) return { title: s.noServerTitle, body: s.noServerBody }
    if (!profile) return { title: s.noProfileTitle, body: s.noProfileBody }
    return undefined
  }

  const server = new ServerProcess({
    bin: bin ?? '',
    readyFile: join(userData, 'run', 'server-ready.json'),
    stampFile: join(userData, 'run', 'server-stamp.json'),
    env: profile ? serverEnv(process.env, profile, app.isPackaged) : process.env,
    log: serverLog,
    note,
    // The system picks the first time; after that the remembered port is reused (see port.ts).
    choosePort: () => choosePort(settings.read().port ?? 0),
    // External TLS port (external identities and loopctl): its port is remembered too; the self-signed certificate lives in the shell's
    // userData/tls and is maintained by the server.
    external: { tlsDir: externalTLSDir, choosePort: () => choosePort(settings.read().externalPort ?? 0) },
    // Only macOS has the prompt (Touch ID or the login password) that makes a confirmation.
    channel: platform === 'darwin',
  })
  let currentAppearance: DesktopAppearance | undefined = parseAppearance(settings.read().appearance)
  nativeTheme.themeSource = nativeThemeSource(currentAppearance)
  const window = new MainWindow({
    // The window title for the default profile carries no name.
    profile: profile?.label === defaultProfile ? undefined : profile?.label,
    background,
    appearance: resolveWindowAppearance(currentAppearance, nativeTheme.shouldUseDarkColors),
    onFirstShow: (win) => void checkGit(win),
    quitting: () => quitting,
    note,
    onAction: (action) => (action === 'retry' ? void server.restart() : void shell.openPath(logDir)),
  })
  // The question before "Restart and Update", asked in the console page (question.ts).
  const questions = new PageQuestions((channel, value) => window.send(channel, value))
  let tray: StatusTray | undefined
  const badge = new Badge(() => window.browserWindow)
  // Created once the app is ready and packaged (startUpdates); undefined in development.
  let updates: UpdateChecker | undefined
  // Waits to reopen the app on its profile after "Restart and Update" (relaunch.ts).
  let relauncher: ChildProcess | undefined
  // On macOS the executable is <bundle>/Contents/MacOS/<name>.
  const appBundle = () => resolve(process.execPath, '..', '..', '..')
  const updateStatus = (): UpdateStatus => updates?.status ?? { state: 'none' }
  const updateView = (): UpdateView => updates?.view() ?? { state: 'none', automatic: automaticUpdates(settings.read()), canInstall: false }

  // The switch "Download and Install Updates Automatically", from the menu bar or the console: saved, and applied at once.
  function setAutoUpdate(on: boolean): UpdateView {
    if (!updates?.view().canInstall) return updateView()
    settings.update({ autoUpdate: on })
    note(`Automatic updates turned ${on ? 'on' : 'off'}`)
    updates.setAutomatic(on)
    return updateView()
  }

  // "Download and Update" (the switch is off unless the person turned it on): downloads the version offered.
  function downloadUpdate(): 'downloading' | 'unavailable' {
    return updates?.download() ? 'downloading' : 'unavailable'
  }

  // Decides whether this build updates itself (a packaged macOS release signed with a Developer ID, see installMode) and starts checking.
  async function startUpdates(): Promise<void> {
    const signature = platform === 'darwin' ? await readSignature(appBundle()) : undefined
    const decided = installMode({ platform, packaged: app.isPackaged, version: app.getVersion(), signature })
    const automatic = automaticUpdates(settings.read())
    note(
      decided.mode === 'auto'
        ? `Updates: ${automatic ? 'downloaded in the background' : 'downloaded when the person chooses Download and Update'}, installed on restart or quit`
        : `Updates: notice only (${decided.reason})`,
    )
    // For trying updates against a local feed instead of GitHub Releases: an HTTP folder with latest-mac.yml and the zip it names. The
    // update must still be signed like this app, or Squirrel.Mac refuses it.
    const feed = process.env.LOOP_NOW_DESKTOP_UPDATE_FEED
    if (feed) {
      autoUpdater.setFeedURL({ provider: 'generic', url: feed })
      note(`Updates: from ${feed} instead of GitHub Releases`)
    }
    const checker = new UpdateChecker(autoUpdater, note, {
      mode: decided.mode,
      current: app.getVersion(),
      native: decided.mode === 'auto' ? squirrel : undefined,
      // Off unless the person turned it on (settings.ts).
      automatic,
      // A version downloaded on an earlier start is in electron-updater's cache folder: only the zip it would download on this Mac counts.
      cached: (found) => cachedDownload(autoUpdater, found.version, arm64Mac()),
    })
    // The log gets each new state, not each step of a download's progress.
    let logged = ''
    checker.on('change', (status) => {
      const now = status.state === 'none' ? '' : `New version ${status.version}: ${status.state}`
      if (now !== '' && now !== logged) note(now)
      logged = now
      tray?.update(server.state, server.url, server.externalUrl)
      window.send(updateStatusChannel, checker.view())
    })
    checker.on('installFailed', (version, err) => void installFailed(version, err))
    updates = checker
    checker.start()
    const back = () => checker.checkOnReturn()
    app.on('browser-window-focus', back)
    powerMonitor.on('resume', back)
    powerMonitor.on('unlock-screen', back)
  }

  // "重启并更新" (Restart and Update), from the menu bar or the console: say how many Agents and task steps the restart interrupts and ask
  // first (only when some are working), then stop the server and let Squirrel.Mac swap the new version in and open it. The app never does
  // this by itself; otherwise the downloaded version installs at the next quit.
  async function restartAndUpdate(): Promise<'restarting' | 'cancelled' | 'unavailable'> {
    const status = updateStatus()
    if (status.state !== 'downloaded' || !updates || confirming || quitting) return 'unavailable'
    confirming = true
    try {
      const go = await confirmRestart({
        version: status.version,
        readWork: async () => {
          const serving = (server.state === 'running' || server.state === 'degraded') && server.url !== undefined
          return serving ? ((await readWork(server.url!)) ?? 'unknown') : server.alive ? 'unknown' : 'idle'
        },
        // Asked by the console page in the window, shown first when the person asked from the menu bar (question.ts: a native message box
        // cannot give both Return and Escape to Cancel). Without a console page to ask in, nothing restarts; a note with a single button
        // says so (Return and Escape can only close it).
        ask: async (prompt) => {
          window.show()
          app.focus({ steal: true })
          if (questions.canAsk) return (await questions.ask(prompt)) ? 'restart' : 'cancel'
          const s = strings().update
          const win = window.browserWindow
          const options = { type: 'info' as const, message: s.cannotAskTitle, detail: s.cannotAskDetail, buttons: [s.close], defaultId: 0 }
          await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))
          return 'cannot ask'
        },
        note,
        strings: strings(),
      })
      if (!go) return 'cancelled'
      if (updateStatus().state !== 'downloaded') return 'unavailable'
      note(`Restarting to install version ${status.version}`)
      quitting = true
      window.showStatus({ title: strings().update.installingTitle(status.version), body: strings().update.installingBody, busy: true })
      await server.stop()
      // Squirrel.Mac reopens the app without arguments; an app started on a profile given as an argument reopens itself on it.
      const args = relaunchArgs(process.argv, process.env)
      relauncher = args ? startRelauncher({ pid: process.pid, bundle: appBundle(), version: status.version, args, log: shellLog.file }) : undefined
      if (updates.install(args ? 'self' : 'squirrel')) return 'restarting'
      relauncher?.kill()
      relauncher = undefined
      quitting = false
      void server.start()
      return 'unavailable'
    } finally {
      confirming = false
    }
  }

  // Squirrel.Mac could not install the version after the person asked: keep running the current version and point to the download page.
  async function installFailed(version: string, err: Error): Promise<void> {
    relauncher?.kill()
    relauncher = undefined
    quitting = false
    if (!server.alive) void server.start()
    const s = strings().update
    app.focus({ steal: true })
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      message: s.failedTitle(version),
      detail: s.failedDetail(err.message),
      buttons: [s.download, s.close],
      defaultId: 0,
      cancelId: 1,
    })
    if (response === 0) void shell.openExternal(releasePage(version))
  }

  const startingView = (): StatusView => ({ title: strings().page.startingTitle, body: strings().page.startingBody, busy: true })
  const failureView = (title: string, body: string): StatusView => {
    const s = strings()
    const full = profile ? `${body}\n${s.page.profileRoot(profile.root)}` : body
    return { title, body: full, log: serverLog.tail(40), actions: { retry: s.page.retry, logs: s.page.logs } }
  }
  const failureBody = (failure: StartFailure | undefined): string => {
    const s = strings().page
    switch (failure?.kind) {
      case 'spawn':
        return s.spawn(bin ?? '', failure.message)
      case 'config':
        return s.config
      case 'locked':
        return s.locked
      case 'timeout':
        return s.timeout(readyTimeoutMs / 1000)
      case 'exited':
        return s.exited(failure.signal ? s.exitSignal(failure.signal) : s.exitCode(failure.code))
      default:
        return ''
    }
  }

  // Checks git once when the window is first shown (the server uses it to fetch repositories); if it is unusable, shows a short notice that
  // can open the system install dialog directly (git-scm.com on Windows). git is not bundled.
  async function checkGit(win: BrowserWindow): Promise<void> {
    if (await gitUsable()) return
    note(platform === 'win32' ? 'git unusable: no git.exe on PATH' : 'git unusable: command line tools not installed')
    const s = strings().git
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      message: s.message,
      detail: platform === 'win32' ? s.detailWindows : s.detail,
      buttons: [platform === 'win32' ? s.installWindows : s.install, s.later],
      defaultId: 0,
      cancelId: 1,
    })
    if (response === 0) installGit()
  }

  // Tray "安装命令行工具" (Install Command Line Tool…). macOS: link /usr/local/bin/loopctl to the fixed Resources/bin/loopctl inside the
  // bundle (which, at packaging time, is linked to the current version's binary).
  // Windows: add resources\bin (holding the copied loopctl.exe) to the user PATH (for the trade-offs see cliInstallMode in platform.ts).
  // Triggered by the user from the menu; both the confirmation dialog and the system's administrator password prompt appear at that point.
  async function installCli(): Promise<void> {
    if (!cliLocation.available) return
    const s = strings().cli
    const info = (message: string, detail: string, type: 'info' | 'warning' = 'info') => dialog.showMessageBox({ type, message, detail })
    if (cliLocation.mode === 'path') return installCliOnPath(info)
    if (!cliLocation.devOverride && !inApplications()) return void (await info(s.moveFirst, s.moveFirstDetail, 'warning'))
    const { link, target } = cliLocation
    const current = await linkState(link, target)
    if (current.state === 'ours') return void (await info(s.already, `${link} → ${target}\n\n${s.external}`))
    const ask =
      current.state === 'other'
        ? { message: s.replace(link), detail: `${s.replaceDetail(current.points ?? link)}\n\n${s.external}`, button: s.replaceButton }
        : { message: s.confirm, detail: `${s.confirmDetail(link)}\n\n${s.external}`, button: s.install }
    app.focus({ steal: true })
    const { response } = await dialog.showMessageBox({ type: 'question', message: ask.message, detail: ask.detail, buttons: [ask.button, s.cancel], defaultId: 0, cancelId: 1 })
    if (response !== 0) return
    const result = cliLocation.devOverride ? await installLinkDirect(target, link) : await installLink(target, link)
    if (result === 'cancelled') return
    if (result instanceof Error) {
      note(`Installing loopctl failed: ${result.message}`)
      return void (await info(s.failed, result.message, 'warning'))
    }
    note(`Installed loopctl: ${link} → ${target}`)
    await info(s.done, `${link} → ${target}\n\n${s.external}`)
  }

  async function installCliOnPath(info: (message: string, detail: string, type?: 'info' | 'warning') => Promise<unknown>): Promise<void> {
    const s = strings().cli
    const dir = cliLocation.binDir
    const current = await readUserPath()
    if (current instanceof Error) {
      note(`Cannot read the user PATH: ${current.message}`)
      return void (await info(s.failed, current.message, 'warning'))
    }
    if (userPathHas(current, dir)) return void (await info(s.pathAlready, `${s.pathAlreadyDetail(dir)}\n\n${s.external}`))
    app.focus({ steal: true })
    const { response } = await dialog.showMessageBox({ type: 'question', message: s.pathConfirm, detail: `${s.pathConfirmDetail(dir)}\n\n${s.external}`, buttons: [s.add, s.cancel], defaultId: 0, cancelId: 1 })
    if (response !== 0) return
    const result = await addToUserPath(dir)
    if (result instanceof Error) {
      note(`Adding loopctl to PATH failed: ${result.message}`)
      return void (await info(s.failed, errorText(result, strings()), 'warning'))
    }
    note(`Added ${dir} to the user PATH`)
    await info(s.pathDone, `${s.pathDoneDetail(dir)}\n\n${s.external}`)
  }

  // Tray "外部身份连接方式…" (External Identity Connection…): the external TLS port's address, the location of the self-signed certificate
  // and the command that configures the token into loopctl, with one click to copy the command.
  // The menu item is only enabled when the server is ready and the external port is open; still guarded here just in case.
  async function showExternal(): Promise<void> {
    const url = server.externalUrl
    if (!url) return
    const s = strings().external
    const caFile = externalCertPath(externalTLSDir)
    const command = loopctlConfigCommand(url, caFile)
    app.focus({ steal: true })
    const { response } = await dialog.showMessageBox({ type: 'info', message: s.title, detail: s.detail(url, caFile, command), buttons: [s.copy, s.close], defaultId: 0, cancelId: 1 })
    if (response === 0) clipboard.writeText(command)
  }

  let previous: ServerState = server.state
  server.on('state', (state) => {
    note(`State: ${previous} → ${state}`)
    tray?.update(state, server.url, server.externalUrl)
    // An automatic restart after a crash keeps the console page (it reconnects by itself); every other start shows the status page.
    if (state === 'starting' && previous !== 'restarting') window.showStatus(startingView())
    if (state === 'failed') {
      window.showStatus(failureView(strings().page.failedTitle, failureBody(server.failure)))
      window.attention()
    }
    if (state === 'crashed') {
      window.showStatus(failureView(strings().page.crashedTitle, strings().page.crashedBody))
      window.attention()
    }
    previous = state
  })
  server.on('ready', (url) => {
    const port = portOf(url)
    const externalPort = server.externalUrl ? portOf(server.externalUrl) : undefined
    const remembered = settings.read()
    const patch = {
      ...(port !== undefined && port !== remembered.port ? { port } : {}),
      ...(externalPort !== undefined && externalPort !== remembered.externalPort ? { externalPort } : {}),
    }
    if (Object.keys(patch).length > 0) settings.update(patch)
    tray?.update(server.state, url, server.externalUrl)
    window.showConsole(url)
  })

  // Quit: stop the server (which stops all Agents), then quit. confirm is true, and the user is asked first, only when the user chooses "退出"
  // (Quit) from the tray or with Cmd+Q (Windows only has the tray: closing the window just tucks it into the tray);
  // every other path (signals, shutdown/log off, the Dock menu, …) quits directly through before-quit without a dialog (Electron's own SIGTERM
  // handling also goes through before-quit, and whether it or our signal handler comes first is not fixed, so before-quit never asks). On macOS
  // a confirmation dialog without a parent window blocks the main thread; signals arriving meanwhile are handled after the user answers.
  async function quit(confirm: boolean): Promise<void> {
    if (confirming || quitting) return
    confirming = true
    try {
      if (confirm && server.alive) {
        const s = strings().quit
        const update = updateStatus()
        app.focus({ steal: true })
        const { response } = await dialog.showMessageBox({
          type: 'question',
          message: s.message,
          detail: update.state === 'downloaded' ? `${s.detail}\n\n${s.update(update.version)}` : s.detail,
          buttons: [s.confirm, s.cancel],
          defaultId: 0,
          cancelId: 1,
        })
        if (response !== 0) return
      }
      quitting = true
      await server.stop()
      note('Quitting')
      // Quit on the next tick: when there is no server to stop, the await above is only one microtask away and still inside Electron's
      // before-quit dispatch, where calling app.quit() again is dropped and the process does not exit (happens both on SIGTERM and when
      // quitting after a failed start).
      setImmediate(() => app.quit())
    } finally {
      confirming = false
    }
  }

  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    void quit(false)
  })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void quit(false))
  app.on('second-instance', () => window.show())
  app.on('activate', () => window.show())
  // Closing the window only hides it; the app does not quit.
  app.on('window-all-closed', () => undefined)

  void app.whenReady().then(() => {
    if (background) app.dock?.hide()
    // In development, Electron.app carries Electron's icon; the packaged app uses its own icon.
    if (!app.isPackaged) app.dock?.setIcon(join(__dirname, '..', 'assets', 'icon.png'))
    setAppMenu(() => void quit(true))
    handleNotifications({ trusted: (event) => window.trusts(event), open: (path) => window.navigate(path), badge: (count) => badge.set(count) })
    handlePathPicker({ trusted: (event) => window.trusts(event), window: () => window.browserWindow, platform })
    ipcMain.handle(
      confirmChannel,
      confirmHandler({
        trusted: (event) => window.trusts(event),
        // Touch ID, or the login password where there is none (the prompt's own fallback).
        prompt: platform === 'darwin' ? (reason) => systemPreferences.promptTouchID(reason) : undefined,
        reason: (request) => (request.action === 'enable_terminal' ? strings().confirm.enableTerminal : strings().confirm.allowDevice(request.deviceName)),
        ask: (request) => server.confirm(request),
        focus: () => window.show(),
        note,
      }),
    )
    const getCliStatus = () =>
      readCliStatus({
        location: cliLocation,
        inApplications: inApplications(),
        externalAvailable: (server.state === 'running' || server.state === 'degraded') && server.url !== undefined && server.externalUrl !== undefined,
      })
    ipcMain.handle(cliStatusChannel, cliStatusHandler({ trusted: (event) => window.trusts(event), getStatus: getCliStatus }))
    ipcMain.handle(
      cliInstallChannel,
      cliInstallHandler({
        trusted: (event) => window.trusts(event),
        location: cliLocation,
        strings,
        getStatus: getCliStatus,
        confirmReplace: (options: CliDialogMessage) => {
          const win = window.browserWindow
          return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)
        },
        note,
      }),
    )
    ipcMain.handle(updateStatusChannel, (event) => (window.trusts(event) ? updateView() : undefined))
    ipcMain.handle(updateInstallChannel, (event) => (window.trusts(event) ? restartAndUpdate() : 'unavailable'))
    // The question before "Restart and Update" (question.ts). A page that stops listening, or goes away while a question is open (another
    // page loads, a reload, a crash), leaves it answered with Cancel.
    const watchedPages = new WeakSet<WebContents>()
    ipcMain.on(questionListeningChannel, (event, on: unknown) => {
      if (!window.trusts(event)) return
      questions.setListening(on === true)
      if (on !== true || watchedPages.has(event.sender)) return
      watchedPages.add(event.sender)
      const contents = event.sender
      contents.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) questions.pageGone()
      })
      contents.on('render-process-gone', () => questions.pageGone())
      contents.once('destroyed', () => questions.pageGone())
    })
    ipcMain.on(questionAnswerChannel, (event, raw: unknown) => {
      if (!window.trusts(event) || !raw || typeof raw !== 'object') return
      const { id, restart } = raw as { id?: unknown; restart?: unknown }
      questions.answer(id, restart)
    })
    ipcMain.handle(updateDownloadChannel, (event) => (window.trusts(event) ? downloadUpdate() : 'unavailable'))
    ipcMain.handle(updateAutomaticChannel, (event, on: unknown) => (window.trusts(event) && typeof on === 'boolean' ? setAutoUpdate(on) : undefined))
    ipcMain.on('loop-now:full-screen', (event) => window.trusts(event) && window.tellFullScreen())
    ipcMain.on('loop-now:appearance', (event, raw) => {
      if (!window.trusts(event)) return
      const appearance = parseAppearance(raw)
      if (!appearance) return
      currentAppearance = appearance
      nativeTheme.themeSource = nativeThemeSource(appearance)
      window.setAppearance(resolveWindowAppearance(appearance, nativeTheme.shouldUseDarkColors))
      settings.update({ appearance })
    })
    nativeTheme.on('updated', () => {
      window.setAppearance(resolveWindowAppearance(currentAppearance, nativeTheme.shouldUseDarkColors))
    })
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) =>
      callback(permission === 'clipboard-sanitized-write' || permission === 'fullscreen'),
    )
    // Shutdown, restart or log off: hold off the system shutdown first, stop the server, then quit. The type declaration has no parameter,
    // but an event that supports preventDefault is actually passed in.
    powerMonitor.on('shutdown', ((event: Electron.Event) => {
      event.preventDefault()
      void quit(false)
    }) as () => void)
    tray = new StatusTray(
      {
        update: () => {
          const status = updateStatus()
          if (status.state !== 'none') void shell.openExternal(releasePage(status.version))
        },
        install: () => void restartAndUpdate(),
        download: () => void downloadUpdate(),
        autoUpdate: () => void setAutoUpdate(!updateView().automatic),
        open: () => window.show(),
        browser: () => server.url && void shell.openExternal(server.url),
        logs: () => void shell.openPath(logDir),
        cli: () => void installCli(),
        external: () => void showExternal(),
        restart: () => void server.restart(),
        quit: () => void quit(true),
      },
      profile,
      updateView,
      platform,
      cliLocation.available,
    )
    tray.update(server.state, server.url, server.externalUrl)
    if (app.isPackaged) void startUpdates()
    const view = blocked()
    if (view) {
      window.showStatus(view)
      return
    }
    void server.start()
  })
}
