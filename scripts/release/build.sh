#!/usr/bin/env bash
# Release build: produces the loop-now release directory and archive for this machine's platform, and writes the
# checksum. The release directory contains:
#   loop-server               the server, with the console embedded
#   loopctl-dist/<version>/   loopctl for every platform, with its SHA256SUMS and manifest.json
#   plugins/host/main.js      the plugin host; plugins/official/ holds the official plugins
#   drawing-helper/           the program that draws for Agents, run with the bundled Node; it takes the editor's fonts
#                             from the console inside loop-server, so they are in the archive once
#   loop-now-browser-host     Chrome's native messaging helper: the server registers it (desktop app, or
#                             `loop-server browser-host install`) so the extension from the Chrome Web Store finds it
#   browser-extension/        Loop Now's Chrome extension, for development: the server keeps a copy in its data folder
#                             to load unpacked (Settings › Browser › For development)
#   runtime/node/             the official Node (with npm), for Loop Now's own work: the plugin host, plugin npm, the
#                             drawing program and CLI verification. No Agent runtime is bundled: Pi, Claude Code, Codex
#                             and the others are CLIs the person installs.
# Unless configured otherwise, loop-server uses these bundled files (see Bundled* in internal/server/config), so it
# runs as soon as the archive is unpacked.
#
#   scripts/release/build.sh [--only <os>/<arch>] [--smoke] <version> <output directory>
#
# --only builds for another platform than this machine's (Go cross-compiles; the Node of that platform is downloaded);
# --smoke starts the result once, so it needs the target to be this machine.
# LOOP_NOW_CODESIGN_IDENTITY (macOS only): sign the macOS loopctl binaries with this identity before their manifest is
# written (release.yml sets it to the Developer ID Application identity when the signing secrets are there; the desktop
# app's packaging signs everything else in the bundle). Unset: they keep the linker's ad-hoc signature.
# Needs: Go, Node 24.21.0 (to build the console, the plugin host, the drawing program and the Chrome extension), git,
# curl, and network access (to download Node and install the dependencies).
set -euo pipefail

NODE_VERSION=24.21.0

only="" smoke=0
while [ $# -gt 0 ]; do
	case "$1" in
	--only) only="$2"; shift 2 ;;
	--smoke) smoke=1; shift ;;
	-*) echo "Unknown option: $1" >&2; exit 2 ;;
	*) break ;;
	esac
done
if [ $# -ne 2 ]; then
	sed -n '2,15p' "$0" >&2
	exit 2
fi
version="$1"
mkdir -p "$2"
out="$(cd "$2" && pwd)"
root="$(cd "$(dirname "$0")/../.." && pwd)"

fail() { echo "Release build failed: $*" >&2; exit 1; }
step() { echo "==> $*" >&2; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

host="$(go env GOHOSTOS)/$(go env GOHOSTARCH)"
target="${only:-$host}"
[ "$smoke" = 0 ] || [ "$target" = "$host" ] || fail "--smoke starts the result, so the target must be this machine's platform ${host}; got --only $target."
goos="${target%/*}" goarch="${target#*/}"
case "$goarch" in amd64) nodearch=x64 ;; arm64) nodearch=arm64 ;; *) fail "Unsupported architecture $goarch." ;; esac
[ "$(node --version)" = "v$NODE_VERSION" ] || fail "Building the console needs Node ${NODE_VERSION}; found $(node --version)."

name="loop-now-$version-$goos-$goarch"
bundle="$out/$name"
cache="$out/.cache"
rm -rf "$bundle" "$out/$name.tar.gz" "$out/$name.tar.gz.sha256"
mkdir -p "$bundle" "$cache"

step "Build the console (same-origin API: /api/v1)"
(cd "$root/web" && npm ci --no-audit --no-fund && VITE_LOOP_NOW_API_BASE=/api/v1 npm run build)
rm -rf "$root/internal/server/webui/dist"
cp -R "$root/web/dist" "$root/internal/server/webui/dist"

step "Build the plugin host"
(cd "$root/plugins" && npm ci --ignore-scripts --no-audit --no-fund && npm run build)

step "Build the drawing program"
(cd "$root/drawing-helper" && npm ci --ignore-scripts --no-audit --no-fund && npm run build)

step "Build the Chrome extension"
(cd "$root/extension" && npm ci --no-audit --no-fund && npm run build)

step "Build the loopctl release directory $version${LOOP_NOW_CODESIGN_IDENTITY:+ (macOS binaries signed)}"
rm -rf "$cache/loopctl-dist"
(cd "$root" && go run ./cmd/loopctl-dist -version "$version" -out "$cache/loopctl-dist" ${LOOP_NOW_CODESIGN_IDENTITY:+-codesign "$LOOP_NOW_CODESIGN_IDENTITY"})

step "Build loop-server ${version} ($goos/${goarch}, console embedded)"
(cd "$root" && CGO_ENABLED=0 GOOS="$goos" GOARCH="$goarch" go build -trimpath -tags embedweb \
	-ldflags "-s -w -X loop-now/internal/buildinfo.version=$version" -o "$bundle/loop-server" ./cmd/loop-server)

step "Build the browser helper ($goos/${goarch})"
host_bin=loop-now-browser-host
[ "$goos" = windows ] && host_bin=loop-now-browser-host.exe
(cd "$root" && CGO_ENABLED=0 GOOS="$goos" GOARCH="$goarch" go build -trimpath -ldflags "-s -w" -o "$bundle/$host_bin" ./cmd/loop-now-browser-host)

step "Assemble the release directory"
cp -R "$cache/loopctl-dist" "$bundle/loopctl-dist"
mkdir -p "$bundle/plugins/host"
cp "$root/plugins/host/dist/main.js" "$bundle/plugins/host/main.js"
tar -C "$root/plugins" --exclude node_modules -cf - official | tar -C "$bundle/plugins" -xf -
cp -R "$root/extension/dist" "$bundle/browser-extension"

# With the fonts of the console, where the server takes them from: a picture with texts, a PNG and a WebP.
step "Add the drawing program and let it make a picture"
cp -R "$root/drawing-helper/dist" "$bundle/drawing-helper"
fonts="$(find "$root/web/dist/assets" -type d -path '*/excalidraw-*/fonts')"
[ -n "$fonts" ] || fail "The console has no fonts of the drawing editor (assets/excalidraw-*/fonts)."
node -e 'const { elements, files } = JSON.parse(fs.readFileSync(process.argv[1])); console.log(JSON.stringify({ id: 1, do: "picture", format: "png", elements, files }))' \
	"$root/drawing-helper/test/drawings/pictures.excalidraw" | node "$bundle/drawing-helper/main.js" --fonts "$fonts" | grep '"ok":true' >/dev/null ||
	fail "The drawing program does not work from the release directory."

# fetch <file> <url>: a build machine can be without network for a moment, so it tries again for a few minutes.
fetch() {
	curl -fsSL --connect-timeout 20 --retry 6 --retry-delay 10 --retry-all-errors -o "$1" "$2"
}

step "Bundle Node $NODE_VERSION"
node_tar="node-v$NODE_VERSION-$goos-$nodearch.tar.gz"
if [ ! -f "$cache/$node_tar" ]; then
	fetch "$cache/$node_tar.part" "https://nodejs.org/dist/v$NODE_VERSION/$node_tar"
	mv "$cache/$node_tar.part" "$cache/$node_tar"
fi
fetch "$cache/SHASUMS256-$NODE_VERSION.txt" "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt"
want="$(awk -v f="$node_tar" '$2 == f {print $1}' "$cache/SHASUMS256-$NODE_VERSION.txt")"
[ -n "$want" ] && [ "$(sha256 "$cache/$node_tar")" = "$want" ] || fail "The checksum of $node_tar does not match the one published on nodejs.org."
mkdir -p "$bundle/runtime/node"
tar -xzf "$cache/$node_tar" -C "$bundle/runtime/node" --strip-components=1

if [ "$smoke" = 1 ]; then
	step "Start the release directory once"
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
	grep -q '"path": "'"$tmp/data/browser-host/$host_bin"'"' "$tmp/NativeMessagingHosts/app.loop_now.browser.json" || fail "The browser helper was not registered."
	curl -fsS "$url/api/v1/browser" | grep -q '"nativeHost":{"installed":true' || fail "GET /browser does not show the browser helper as installed."
	answer="$(printf '\025\000\000\000{"type":"connection"}' | "$tmp/data/browser-host/$host_bin" chrome-extension://fnfgpeofacpkiafajjiphfgmhfemeaie/ | tail -c +5)"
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
fi

step "Package"
tar -czf "$out/$name.tar.gz" -C "$out" "$name"
echo "$(sha256 "$out/$name.tar.gz")  $name.tar.gz" >"$out/$name.tar.gz.sha256"
du -sh "$bundle" "$out/$name.tar.gz" >&2
cat "$out/$name.tar.gz.sha256"
