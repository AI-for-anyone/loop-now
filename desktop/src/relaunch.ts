import { spawn, type ChildProcess } from 'node:child_process'
import { profileArg } from './profile'

// After "Restart and Update", Squirrel.Mac reopens the app through Launch Services, which passes no arguments: an app started with
// --profile=<x> (or LOOP_NOW_DESKTOP_PROFILE) would come back on the default profile, the person's own data. Such an app reopens itself
// instead: the arguments to pass on, or undefined when Squirrel's own reopening is right (no profile given at start: the default one, or
// the one desktop.json chooses, which is read again).
export function relaunchArgs(argv: string[], env: NodeJS.ProcessEnv): string[] | undefined {
  const profile = profileArg(argv, env)
  return profile === undefined ? undefined : [`--profile=${profile}`]
}

// A detached shell that waits for the app (pid) to exit and for Squirrel.Mac to put the new version in the bundle (Info.plist's
// CFBundleShortVersionString), then opens the bundle with args; when the new version does not arrive within versionWaitMs, it opens what
// is there (the update failed, and the old version comes back with its profile).
const script = `
pid=$1; bundle=$2; version=$3; opener=$4; poll=$5; tries=$6; shift 6
while kill -0 "$pid" 2>/dev/null; do sleep "$poll"; done
i=0
while [ "$i" -lt "$tries" ]; do
  v=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$bundle/Contents/Info.plist" 2>/dev/null)
  [ "$v" = "$version" ] && break
  sleep "$poll"
  i=$((i + 1))
done
exec "$opener" -n "$bundle" --args "$@"
`

export function startRelauncher(o: {
  pid: number
  bundle: string
  version: string
  args: string[]
  opener?: string
  pollMs?: number
  versionWaitMs?: number
}): ChildProcess {
  const pollMs = o.pollMs ?? 500
  const tries = Math.ceil((o.versionWaitMs ?? 120_000) / pollMs)
  const child = spawn('/bin/sh', ['-c', script, 'relaunch', String(o.pid), o.bundle, o.version, o.opener ?? '/usr/bin/open', String(pollMs / 1000), String(tries), ...o.args], {
    detached: true,
    stdio: 'ignore',
  })
  child.unref()
  return child
}
