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

// A detached shell that waits for the app (pid) to exit, then for Squirrel.Mac's installer to finish, and opens the bundle with args.
// The installer (ShipIt) runs as the launchd job <bundle identifier>.ShipIt: it starts before the app quits, copies and checks the
// whole new app (from seconds to minutes for ours), and cancels the update ("App Still Running Error") if the app is running again
// by then.
// So the bundle is opened once the new version is in it (Info.plist's CFBundleShortVersionString) and the installer has quit (it
// checks the app in place and removes its backup after moving it in; at most installerFinish more), and otherwise only once the
// installer has stopped (not running for installerGone in a row; launchd restarts a failed one within seconds), when no installer ran
// at all within installerUnseen, or after the longest wait; in those cases the update failed and the old version comes back with its
// profile. The reason goes to the shell log.
const script = `
pid=$1 bundle=$2 version=$3 opener=$4 launchctl=$5 log=$6 poll=$7 goneTries=$8 unseenTries=$9 limitTries=\${10} finishTries=\${11}
shift 11
plist="$bundle/Contents/Info.plist"
read_plist() { /usr/libexec/PlistBuddy -c "Print :$1" "$plist" 2>/dev/null; }
label="$(read_plist CFBundleIdentifier).ShipIt"
while kill -0 "$pid" 2>/dev/null; do sleep "$poll"; done
seen=0 gone=0 placed=0 i=0
while :; do
  v=$(read_plist CFBundleShortVersionString)
  if "$launchctl" list "$label" 2>/dev/null | grep -q '"PID" = '; then running=1 seen=1 gone=0; else running=0 gone=$((gone + 1)); fi
  if [ "$v" = "$version" ]; then
    if [ "$running" = 0 ]; then why="version $version is in place"; break; fi
    placed=$((placed + 1))
    if [ "$placed" -ge "$finishTries" ]; then why="version $version is in place; the installer was still running"; break; fi
  fi
  if [ "$seen" = 1 ] && [ "$gone" -ge "$goneTries" ]; then why="the installer stopped without installing version $version (version \${v:-unknown} is in place)"; break; fi
  if [ "$seen" = 0 ] && [ "$i" -ge "$unseenTries" ]; then why="no installer ran (version \${v:-unknown} is in place)"; break; fi
  if [ "$i" -ge "$limitTries" ]; then why="the installer was still running after the longest wait (version \${v:-unknown} is in place)"; break; fi
  sleep "$poll"
  i=$((i + 1))
done
[ -z "$log" ] || printf '%s Reopening after Restart and Update: %s\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$why" >> "$log" 2>/dev/null
exec "$opener" -n "$bundle" --args "$@"
`

export function startRelauncher(o: {
  pid: number
  bundle: string
  version: string
  args: string[]
  // The shell log, for the line saying why the app was reopened.
  log?: string
  opener?: string
  launchctl?: string
  pollMs?: number
  installerGoneMs?: number
  installerUnseenMs?: number
  installerFinishMs?: number
  maxWaitMs?: number
}): ChildProcess {
  const pollMs = o.pollMs ?? 500
  const tries = (ms: number) => String(Math.ceil(ms / pollMs))
  const child = spawn(
    '/bin/sh',
    [
      '-c',
      script,
      'relaunch',
      String(o.pid),
      o.bundle,
      o.version,
      o.opener ?? '/usr/bin/open',
      o.launchctl ?? '/bin/launchctl',
      o.log ?? '',
      String(pollMs / 1000),
      tries(o.installerGoneMs ?? 10_000),
      tries(o.installerUnseenMs ?? 60_000),
      tries(o.maxWaitMs ?? 30 * 60_000),
      tries(o.installerFinishMs ?? 30_000),
      ...o.args,
    ],
    { detached: true, stdio: 'ignore' },
  )
  child.unref()
  return child
}
