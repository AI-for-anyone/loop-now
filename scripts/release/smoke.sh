#!/usr/bin/env bash
# The smoke test of a release: starts a release directory (what scripts/release/build.sh makes, or its archive unpacked)
# once on this machine, with an empty environment and folders of its own under /tmp, and checks that the server, the
# console, the extension folder and the browser helper work and that it exits cleanly.
#
#   scripts/release/smoke.sh <release directory>
#
# The release directory must be for this machine's platform. scripts/release/build.sh --smoke runs it on what it just
# built; release.yml runs it on the finished macOS arm64 archive, which is built on an Intel Mac (its job smoke-mac).
set -euo pipefail

fail() { echo "Smoke test failed: $*" >&2; exit 1; }

if [ $# -ne 1 ]; then
	echo "Usage: scripts/release/smoke.sh <release directory>" >&2
	exit 2
fi
[ -x "$1/loop-server" ] || fail "There is no loop-server in $1."
bundle="$(cd "$1" && pwd)"

echo "==> Start the release directory once" >&2
tmp="$(mktemp -d /tmp/loop-now-smoke.XXXXXX)"
# Only the data directory, the work root (must be outside HOME), the ready file and a random port are given; Node,
# loopctl and the plugin host all come from the bundle. No Pi is needed to start.
# The browser helper is registered only in a folder of the smoke test, never with this machine's browsers.
run() {
	exec env -i HOME="$tmp/home" PATH=/usr/bin:/bin LOOP_NOW_DATA_DIR="$tmp/data" LOOP_NOW_WORK_ROOT="$tmp/work" \
		LOOP_NOW_LISTEN_ADDR=127.0.0.1:0 LOOP_NOW_READY_FILE="$1" LOOP_NOW_CONSOLE_ORIGINS=none \
		LOOP_NOW_BROWSER_NATIVE_HOST="$tmp/NativeMessagingHosts" "$bundle/loop-server"
}
mkdir -p "$tmp/home"
# exec makes the background job's PID loop-server itself, so the TERM below reaches it.
(exec 2>"$tmp/server.log"; run "$tmp/ready.json") &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for _ in $(seq 1 120); do [ -s "$tmp/ready.json" ] && break; sleep 0.5; done
[ -s "$tmp/ready.json" ] || { tail -20 "$tmp/server.log" >&2; kill "$pid" 2>/dev/null; fail "The server did not write the ready file."; }
url="$(sed -E 's/.*"url":"([^"]+)".*/\1/' "$tmp/ready.json")"
curl -fsS "$url/healthz" | grep -q '"ok":true' || fail "The health check failed."
curl -fsS "$url/" | grep -qi '<!doctype html' || fail "The embedded console is not served."
# Pi is checked like the other CLIs, on the login shell's PATH (found or not, it is listed).
curl -fsS "$url/api/v1/runtimes" | grep -q '"id":"pi"' || fail "The runtimes do not list Pi."
[ ! -e "$bundle/runtime/pi" ] || fail "The release directory must not bundle Pi."
# The Chrome extension the person loads is a copy in the data folder that knows this server.
[ -f "$tmp/data/browser-extension/manifest.json" ] && [ -f "$tmp/data/browser-extension/loop-now.json" ] || fail "The browser extension folder was not prepared."
curl -fsS "$url/api/v1/browser" | grep -q '"folder":"' || fail "GET /browser does not show the extension folder."
# The browser helper is registered and answers {type: connection} with this server (Chrome's framing: a 4-byte
# little-endian length, then JSON).
grep -q '"path": "'"$tmp/data/browser-host/loop-now-browser-host"'"' "$tmp/NativeMessagingHosts/app.loop_now.browser.json" || fail "The browser helper was not registered."
curl -fsS "$url/api/v1/browser" | grep -q '"nativeHost":{"installed":true' || fail "GET /browser does not show the browser helper as installed."
answer="$(printf '\025\000\000\000{"type":"connection"}' | "$tmp/data/browser-host/loop-now-browser-host" chrome-extension://fnfgpeofacpkiafajjiphfgmhfemeaie/ | tail -c +5)"
# The answer holds the extension's key: never print it.
case "$answer" in *"\"server\":\"$url\""*) ;; *) fail "The browser helper did not answer with this server's address." ;; esac
set +e
(run "$tmp/ready2.json") 2>/dev/null
code=$?
set -e
[ "$code" = 3 ] || fail "A second instance on the same data directory should exit with 3; it exited with $code."
kill -TERM "$pid"
wait "$pid" || fail "The server did not exit cleanly."
trap - EXIT
[ ! -e "$tmp/ready.json" ] || fail "The ready file should be deleted after exit."
rm -rf "$tmp"
