import { app, Menu, Tray, nativeImage } from 'electron'
import { join } from 'node:path'
import { current, trayIcon, type PlatformId } from './platform'
import { defaultProfile, overridableDirs, type Profile } from './profile'
import type { ServerState } from './server'
import { strings, type Strings } from './strings'
import type { UpdateStatus, UpdateView } from './updates'

export type TrayAction = 'update' | 'download' | 'install' | 'autoUpdate' | 'open' | 'browser' | 'logs' | 'cli' | 'external' | 'restart' | 'quit'
// checked makes the item a checkbox.
export type TrayItem = { label: string; enabled: boolean; action?: TrayAction; checked?: boolean } | 'separator'

const serving = (state: ServerState, url: string | undefined): url is string => (state === 'running' || state === 'degraded') && url !== undefined

// The first menu line: the server state, with host and port once ready.
export function trayStatus(state: ServerState, url: string | undefined, s: Strings): string {
  return serving(state, url) ? `${s.state[state]} · ${new URL(url).host}` : s.state[state]
}

// The current profile's name; the default profile shows as "默认" (default).
const profileName = (profile: Profile | undefined, s: Strings) => (profile === undefined || profile.label === defaultProfile ? s.tray.defaultProfile : profile.label)

// The profile line: the profile name, followed by the paths actually used when desktop.json specifies directories for it.
const profileLine = (profile: Profile | undefined, s: Strings) =>
  [s.tray.profile(profileName(profile, s)), ...overridableDirs.flatMap((key) => (profile?.overrides[key] ? [s.tray.dirs[key](profile[key])] : []))].join(' · ')

// The lines about a new version: the download page; or the offer with "Download and Update" below (the switch for automatic updates is
// off, or a download failed); then that it is downloading, then that it is downloaded with "Restart and Update" below.
function updateItems(update: UpdateStatus | undefined, s: Strings): TrayItem[] {
  switch (update?.state) {
    case 'available':
      return [{ label: s.tray.update(update.version), enabled: true, action: 'update' }]
    case 'downloadable':
      return [
        { label: s.tray.offer(update.version), enabled: false },
        { label: s.tray.download, enabled: true, action: 'download' },
      ]
    case 'downloading':
      return [{ label: s.tray.downloading(update.version), enabled: false }]
    case 'downloaded':
      return [
        { label: s.tray.downloaded(update.version), enabled: false },
        { label: s.tray.install, enabled: true, action: 'install' },
      ]
    default:
      return []
  }
}

// The menu bar icon's menu: the first two lines are the state and the current profile (disabled); when there is a new version, the lines
// about it follow (updateItems); below that come Open Window, Open in Browser, logs, Install Command Line Tool (only in the packaged
// app), External Identity Connection (enabled when the server is ready and the external TLS port is open), Restart and Quit.
export function trayItems(
  state: ServerState,
  url: string | undefined,
  profile: Profile | undefined,
  s: Strings,
  packaged = true,
  update?: UpdateStatus,
  externalUrl?: string,
  // The switch "Download and Install Updates Automatically" (off unless the person turned it on); undefined before updates start
  // (development): shown off and greyed.
  autoUpdate?: { checked: boolean; enabled: boolean },
): TrayItem[] {
  return [
    { label: trayStatus(state, url, s), enabled: false },
    { label: profileLine(profile, s), enabled: false },
    ...updateItems(update, s),
    'separator',
    { label: s.tray.open, enabled: true, action: 'open' },
    { label: s.tray.browser, enabled: serving(state, url), action: 'browser' },
    'separator',
    { label: s.tray.logs, enabled: true, action: 'logs' },
    { label: s.tray.cli, enabled: packaged, action: 'cli' },
    { label: s.tray.external, enabled: serving(state, url) && externalUrl !== undefined, action: 'external' },
    { label: s.tray.restart, enabled: state !== 'starting' && state !== 'stopping', action: 'restart' },
    { label: s.tray.autoUpdate, enabled: autoUpdate?.enabled ?? false, action: 'autoUpdate', checked: autoUpdate?.checked ?? false },
    'separator',
    { label: s.tray.quit, enabled: true, action: 'quit' },
  ]
}

export class StatusTray {
  private readonly tray: Tray

  constructor(
    private readonly actions: Record<TrayAction, () => void>,
    private readonly profile: Profile | undefined,
    // What the update check found, with the switch for automatic updates; undefined before updates start.
    private readonly newVersion: () => UpdateView | undefined,
    platform: PlatformId = current,
    private readonly cliAvailable: boolean = app.isPackaged,
  ) {
    // macOS: a file name ending in Template is tinted automatically for a light or dark menu bar, and the @2x file in the same directory is
    // used on high-resolution screens. Windows: .ico, and the system picks among its sizes by DPI.
    this.tray = new Tray(nativeImage.createFromPath(join(__dirname, '..', 'assets', trayIcon(platform))))
    this.tray.setIgnoreDoubleClickEvents(true)
    // Windows convention: left-clicking the notification area icon opens the window, right-clicking shows the menu (on macOS, clicking the
    // icon shows the menu).
    if (platform === 'win32') this.tray.on('click', () => this.actions.open())
  }

  private autoUpdate(): { checked: boolean; enabled: boolean } | undefined {
    const view = this.newVersion()
    return view && { checked: view.automatic, enabled: view.canInstall }
  }

  update(state: ServerState, url: string | undefined, externalUrl?: string): void {
    const s = strings()
    this.tray.setToolTip(`Loop Now · ${profileName(this.profile, s)} — ${trayStatus(state, url, s)}`)
    this.tray.setContextMenu(
      Menu.buildFromTemplate(
        trayItems(state, url, this.profile, s, this.cliAvailable, this.newVersion(), externalUrl, this.autoUpdate()).map((item) => {
          if (item === 'separator') return { type: 'separator' }
          const action = item.action
          const checkbox = item.checked === undefined ? {} : { type: 'checkbox' as const, checked: item.checked }
          return { label: item.label, enabled: item.enabled, ...checkbox, click: action ? this.actions[action] : undefined }
        }),
      ),
    )
  }
}
