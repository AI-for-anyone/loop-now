---
title: Loop Now server configuration reference
titleTemplate: false
description: Check environment variables and defaults for local server addresses, data folders, plugins, process limits and idle timeouts.
---

# Configuration

All server options and defaults are defined in [`internal/server/config/config.go`](https://github.com/AI-for-anyone/loop-now/blob/main/internal/server/config/config.go). The server reads process environment variables; it does not automatically load an `.env` file.

## Frequently adjusted settings

| Variable | Purpose / default |
| --- | --- |
| `LOOP_NOW_LISTEN_ADDR` | Console API; `127.0.0.1:8780` |
| `LOOP_NOW_DATA_DIR` | Database (`db/`) and daily backups (`backups/`); `~/.loop_now` of the server user |
| `LOOP_NOW_WORK_ROOT` | Persistent agent workspaces and runtime files; like the data directory, one server instance at a time (locked by `.loop-now-server.lock`) |
| `LOOP_NOW_CONTEXT_DIR` | Shared project (`projects/<id>/`) and global (`global/`) context folders; `~/.loop_now` of the server user |
| `LOOP_NOW_PLUGIN_HOST_ENTRY` | Absolute path of the plugin host entry run with Node; unset means plugins' platform sides do not run |
| `LOOP_NOW_DRAWING_HELPER` | Absolute path of the entry file of the program that draws for Agents, run with Node while it is needed; unset means Agents cannot draw. It takes the editor's fonts from the console the server serves, or from a `fonts/` folder next to the entry file |
| `LOOP_NOW_PLUGIN_OFFICIAL_DIR` | Absolute path of the official plugins shipped with the platform (one directory per plugin); unset means no `builtin` install source |
| `LOOP_NOW_PLUGIN_MARKET_URL` | `https` address of the official plugin market's `loop-now-market.json`; defaults to the official market index and can point elsewhere |
| `LOOP_NOW_PI_MAX_PROCESSES` | `0` means unlimited; a positive value caps the Agents' runtime processes (every CLI, the name is historical) |
| `LOOP_NOW_PI_IDLE_TIMEOUT` | Idle timeout of an Agent's runtime process (every CLI); `10m` |
| `LOOP_NOW_CONSOLE_ORIGINS` | Cross-origin browser origins allowed to call the API, for the Vite dev server; local port 5173 by default, `none` allows none. The console the server serves itself is same-origin and needs no entry |
| `LOOP_NOW_TEXT_EDIT_MAX` | Largest file the console previews (images included) or edits online in Agent and context folders; `20MiB`. Must not be greater than `LOOP_NOW_MAX_FOLDER_UPLOAD` (`1GiB`), the limit for one file written to these folders |
| `LOOP_NOW_LARK_USER_BUNDLE_DIR` | Optional verified Lark user CLI bundle |
| `LOOP_NOW_RELAY_URL` | The Loop Now relay for the account and the tunnel ([Remote access](#remote-access)); `https://relay.loop-now.app`. `http` only on a loopback host, for a relay in local development |
| `LOOP_NOW_CLOUDFLARED_PATH` | Absolute path of the `cloudflared` to run for the tunnel; when set, it is the only one used. Unset looks on `PATH`, then downloads the pinned release |
| `LOOP_NOW_TERMINAL` | `on` turns the [terminal](#terminal) on at start, for a server the desktop app does not run (the only way to turn it on there); ignored when the desktop app runs the server. Off by default |

## Data directory and backups

The database is SQLite: `data.db` holds platform state and credentials (in plaintext), `events.db` holds run and audit logs. Only one server may use a data directory at a time. Every day the server checkpoints the database, removes run and audit logs older than 90 days, and writes a backup.

| Variable | Purpose / default |
| --- | --- |
| `LOOP_NOW_DATA_DIR` | Data directory; `~/.loop_now` of the server user |
| `LOOP_NOW_BACKUP_DIR` | Where daily backups go, one dated subdirectory each; `<data directory>/backups` |
| `LOOP_NOW_BACKUP_KEEP` | How many daily backups to keep; `2` |

`loop-server backup <directory>` writes a backup on demand, also while the server runs. `loop-server import-postgres` moves an installation from a PostgreSQL-based release once (see [Getting started](/guide/getting-started#moving-from-a-postgresql-based-release)).

## Required for a source installation

| Variable | Purpose |
| --- | --- |
| `LOOP_NOW_NODE_BIN` | Path of the Node binary used to run the plugin host |
| `LOOP_NOW_LOOPCTL_DIST_DIR` | Directory holding the matching-version `loopctl` distribution (a release bundle uses the one next to `loop-server`) |
| `LOOP_NOW_BROWSER_EXTENSION_DIR` | The built Chrome extension (`extension/dist`); a release bundle uses `browser-extension/` next to `loop-server`. Without one, Settings › Browser offers no development copy (the extension from the Chrome Web Store still connects) |

## Release bundle and desktop shell

A release bundle (`scripts/release/build.sh`, or the `release` workflow) unpacks to one directory:

| Path | Contents |
| --- | --- |
| `loop-server` | The server, with the console built in and served on its port at `/` |
| `loopctl-dist/` | `loopctl` for every platform |
| `plugins/host/main.js`, `plugins/official/` | Plugin host and official plugins |
| `drawing-helper/` | The program that draws for Agents and makes pictures of drawings, with the licenses of what is in it (`THIRD-PARTY-LICENSES.txt`) |
| `loop-now-browser-host` | Chrome's native messaging helper, which tells Loop Now's extension where this server is; the server copies it to `<data directory>/browser-host` when it registers it ([Agents in your Chrome](../guide/browser.md)) |
| `browser-extension/` | Loop Now's Chrome extension, for development: the server keeps a copy in `<data directory>/browser-extension` to load unpacked |
| `runtime/node/` | Node 24.21.0 with npm, for the plugin host and the drawing program |

When `LOOP_NOW_NODE_BIN`, `LOOP_NOW_LOOPCTL_DIST_DIR`, `LOOP_NOW_PLUGIN_HOST_ENTRY`, `LOOP_NOW_PLUGIN_OFFICIAL_DIR` or `LOOP_NOW_DRAWING_HELPER` is unset and the matching file sits next to `loop-server`, the server uses it, so the machine needs no Node of its own. No agent CLI is bundled: Claude Code, Codex, Pi, Antigravity and Grok are installed by the person and found on the login shell's `PATH`, and the agents run with that `PATH` like the person's terminal (the bundled Node is not put on it).

| Variable | Purpose |
| --- | --- |
| `LOOP_NOW_WEB_DIR` | Serve the console from this directory instead of the built-in one |
| `LOOP_NOW_READY_FILE` | Once serving, write `{"url","pid","version"}` to this file (removed on shutdown); use it with `LOOP_NOW_LISTEN_ADDR=127.0.0.1:0` to learn the port. Readiness: `GET <url>/healthz` |
| `LOOP_NOW_BROWSER_NATIVE_HOST` | Register the native messaging helper so the extension from the Chrome Web Store finds this server: `on` registers it with the current user's Chrome (and Chromium, Edge, Brave when installed; on Windows in `HKEY_CURRENT_USER`) on every start, as the desktop app does; `off` never; absolute `NativeMessagingHosts` folders separated like `PATH` register it only there (a test Chrome profile's `<user-data-dir>/NativeMessagingHosts`). Unset: only after `loop-server browser-host install` |
| `LOOP_NOW_BROWSER_HOST_BIN` | The helper to register; `loop-now-browser-host` next to `loop-server` by default |

Exit codes of `loop-server`: `0` normal shutdown, `1` other startup failure or an error while shutting down, `2` invalid configuration, `3` the data directory or the work root is used by another instance, `4` a listen address is already in use.

<a id="phones-and-other-devices"></a>

## Remote access {#remote-access}

**Global settings › Remote access** lets a phone or another computer use the same console from anywhere: this computer signs in to a Loop Now account, gets an address `https://<hostname>.loop-now.app`, and keeps a Cloudflare Tunnel open to a second listener, the port for other devices (the remote door in the API). The listener a request arrives on decides what it may do, never the request's headers.

- **Loop Now account.** "Sign in" opens the Loop Now relay's sign-in page (`relay.loop-now.app`) in the system browser; after you approve there, the browser comes back to this computer once, on a loopback port the server opened for it (PKCE, a one-time code). The relay's credential is kept in `<data directory>/relay/host.json`, readable only by the server's user, and never logged or shown. "Sign out" revokes it at the relay and deletes it, and turns access from phones off; the address stays reserved for this computer.
- **Access from phones (off by default).** Turning it on (needs a signed-in account) opens the port for other devices, registers this computer at the relay once (its address stays the same from then on), and runs `cloudflared`, which keeps the tunnel open from this computer, so no router setup is needed. The server uses `LOOP_NOW_CLOUDFLARED_PATH`, else a `cloudflared` 2026.10.3 or newer on `PATH`, else it downloads the pinned release from Cloudflare's GitHub releases into `<data directory>/tools/cloudflared` and checks its SHA-256. When `cloudflared` exits or loses Cloudflare for two minutes, the server brings the tunnel up again and restarts it, waiting longer after each quick failure; at start-up with the switch on it does the same. Turning it off stops `cloudflared`. "Release address" deletes the tunnel and the address at the relay; turning access on again gets a new address. The computer must keep running (closing the desktop app's window keeps it running; quitting stops it).
- **Port for other devices.** It listens on `127.0.0.1` at a port the server picks and keeps across restarts, or at a port you set (`GET` / `PUT /api/v1/remote-access`); the tunnel forwards to it. Turning it off closes every connection on it and turns access from phones off.
- **Pairing.** "Add device" makes a one-time code, valid for 10 minutes, shown as a QR code and a link `<address>/pair#<code>` (the tunnel's address while it is online, otherwise the port's own); the code sits in the link's fragment, so it never reaches a server as a path or query and is never logged. Only this computer can make codes. After 10 wrong codes in a minute, pairing waits a minute.
- **This computer's name.** Every computer has a name, shown in the account's list of computers and in the consoles of its other computers. It is the computer's own name (on macOS the computer name from System Settings › General › Sharing; elsewhere the host name) until you change it on the same page; it may have at most 64 characters, and no control characters, line breaks or text-direction controls. The relay is told at registration and whenever the name changes (`GET` / `PATCH /api/v1/computer`).
- **Open with the Loop Now account.** `https://loop-now.app/computers` lists the computers signed in to your account, online or not. Signed in there, tap an online one and you are in its console, with no pairing link: the relay checks that the computer is yours and online, asks it through its tunnel for a one-time pairing code (valid for 2 minutes), and sends the browser to its `/pair#<code>`. The call is signed with a secret the relay gave this computer (kept in `<data directory>/relay/host.json`, never logged); a call that is not signed right, more than 2 minutes off this computer's clock, or repeated, is refused, and so is every call while access from phones is off. The pair page at a computer's own address offers **Sign in with Loop Now account**, which goes the same way. The device appears in the device list like any other and is removed the same way; QR and link pairing still work without an account.
- **Switching computers.** While this computer is signed in and the account has other computers, the account menu at the bottom left of the console lists them with an online dot (in a narrow window the bar at the top does); choosing one opens it through `https://loop-now.app/open/<id>` (in a new tab; from the desktop app in the system browser).
- **The Android app.** Every release has the Loop Now app for Android among its files: `LoopNow-android.apk` ([the newest](https://github.com/AI-for-anyone/loop-now/releases/latest/download/LoopNow-android.apk)). Open it on the phone to install it (Android asks once to allow installs from the browser or the files app); the app of a newer release installs over it and keeps you signed in. Signed in to your Loop Now account, it lists your computers, opens the console of an online one, and can notify you of approvals, questions and finished tasks. A phone with an earlier test build of the app, signed with another key, must uninstall that once first: Android refuses an update signed with a different key ("App not installed").
- **Sessions.** A paired device gets full access to the console. Its session lives in a cookie (HttpOnly, SameSite=Strict, Secure over HTTPS); the server keeps only a hash of it. A device unused for 30 days must pair again; removing a device ends its session at once and closes its open event streams.
- **What the port for other devices refuses.** Every API request without a device session, except pairing (the console's own files are served to anyone, so the pairing page can load); making pairing codes, the device list and the port setting, even with a session; requests whose `Origin` is not the port's own (its loopback address, or `https://<hostname>` as the relay gave it; the `Host` header does not count), `Origin: null` included, and changes without an `Origin` (except the relay's signed call above); tokens in an `Authorization` header; the Agent API and plugin hooks. The dialog to choose a path is not offered there, since it would open on this computer's screen.
- The local console listener and the external TLS port for external identities and `loopctl` are unchanged.

## Terminal {#terminal}

**Terminal** in the console runs a shell of this computer's user on a pseudo-terminal, like a terminal over SSH: full-screen programs, colours, resizing and Ctrl-C work. It is meant for remote use (a phone or another computer through Remote access) and works in the console on the computer too. Opened from an Agent's three dots, it starts in that Agent's working folder.

- **Off by default.** Turning it on in **Settings › Terminal** needs your confirmation on this computer: the desktop app (macOS) shows the system's own prompt, Touch ID or your login password, and only then gives the page a one-time confirmation for that change. A request to the local API without it, which an Agent's shell could send, is refused. A server the desktop app does not run takes no confirmation: there only `LOOP_NOW_TERMINAL=on` at start turns the terminal on. Turning it off needs nothing and ends every terminal.
- **Who may use it.** The console on this computer; devices paired through the Loop Now account this computer is signed in to (opened from the phone app or `loop-now.app/computers`); and devices paired with a code once you allow each one in the device list, again with the confirmation. Signing out of the account, or into another one, takes it from the account's devices at once; removing a device or taking its permission back closes its terminal connections at once. External identities' tokens, plugins and Agents never get a terminal.
- **Never available** when the server runs as root (such as in the Docker image), when its console listens on an address other than loopback (`LOOP_NOW_LISTEN_ADDR`), or on Windows.
- **What a terminal is.** Your login shell (`$SHELL`, else zsh on macOS and bash on Linux) in your home folder, as your user, with an environment built from scratch: none of the server's own variables reach it, and the shell's profile adds the rest. Up to 8 run at once. A terminal keeps running when the connection drops; opening it again from any allowed device shows what scrolled by (the last 1 MiB) and carries on. It ends when its shell exits, when you close it, when the terminal is turned off, when Loop Now stops, or after 24 hours with nobody attached; then every process of its session ends, except programs that left it (a tmux server, `setsid`) or ignore the hang-up (`nohup`), as over SSH.
- **Usage record.** Settings › Terminal lists who turned it on or off, which devices were allowed, and who opened, attached to and closed terminals, when, for 30 days. Loop Now never records what was typed or shown; your shell keeps its own history as usual.

## Security boundaries

The current release is intended for **trusted personal use**:

- The console has no authentication. Keep it on loopback rather than exposing it to a public network. Other devices come in through Remote access above, as paired devices.
- Agents execute local commands under the server's operating-system user. A separate task directory is not an OS security sandbox.
- Plugins execute code; install sources you trust. Model and tool access also depends on the credentials and permissions you provide.
- Conversation history is persistent, but a server restart is not a promise of uninterrupted execution or automatic replay of in-flight work. Prefer updating when agents are idle.
