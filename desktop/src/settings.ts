import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import type { DesktopAppearance } from './bridge'

// The shell's own settings (userData/settings.json). Only shell concerns; all business settings live in the server.
// Files from older versions may also hold cliPrompted (the first-launch loopctl prompt, removed); it is ignored and left in place.
export type Settings = {
  // The port the server actually listened on last time.
  port?: number
  // The port the external TLS port (for external identities and loopctl) actually listened on last time.
  externalPort?: number
  // Last appearance reported by the console, used to initialize the window background without flashing.
  appearance?: DesktopAppearance
  // The switch "Download and install updates automatically" (updates.ts); on only when the person turned it on (see automaticUpdates).
  autoUpdate?: boolean
}

// Whether new versions download by themselves: only when the person turned the switch on. Unset (an install where the switch was never
// touched, which earlier versions counted as on) means off, so a new version is only offered for "Download and Update".
export const automaticUpdates = (settings: Settings): boolean => settings.autoUpdate === true

export class SettingsFile {
  constructor(readonly file: string) {}

  read(): Settings {
    try {
      const value: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      return value && typeof value === 'object' ? (value as Settings) : {}
    } catch {
      return {}
    }
  }

  update(patch: Settings): void {
    const next = { ...this.read(), ...patch }
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
    renameSync(tmp, this.file)
  }
}
