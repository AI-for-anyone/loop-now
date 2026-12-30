<p align="center"><img src="web/public/favicon.svg" width="96" alt="Loop Now"></p>

<p align="center"><strong>Your coding agents, one workspace. Claude Code, Codex, Antigravity, Grok and Pi working together — on your computer, reachable from your phone.</strong></p>

<p align="center"><img src="docs/readme/hero.png" width="100%" alt="Loop Now console: an Agent on Claude Code drafts a fix plan, with a file card, a code patch, its tool line and run log"></p>

<p align="center">
  <a href="https://github.com/AI-for-anyone/loop-now/releases/latest"><img src="https://img.shields.io/github/v/release/AI-for-anyone/loop-now?label=release" alt="Latest release"></a>
  <a href="https://github.com/AI-for-anyone/loop-now/stargazers"><img src="https://img.shields.io/github/stars/AI-for-anyone/loop-now?style=flat" alt="GitHub stars"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MITNC--1.0-blue" alt="MITNC-1.0"></a>
  <img src="https://img.shields.io/badge/desktop-macOS%20Apple%20silicon-black" alt="Desktop app: macOS Apple silicon">
  <img src="https://img.shields.io/badge/server-macOS%20%7C%20Linux-555" alt="Server: macOS and Linux">
</p>

<p align="center">
  <a href="https://loop-now.app/">Website</a> ·
  <a href="#quick-start">Install</a> ·
  <a href="#install-with-your-agent">Install with your agent</a> ·
  <a href="#use-cases">Use cases</a> ·
  <a href="#why-loop-now">Why Loop Now</a> ·
  <a href="#docs">Docs</a> ·
  <a href="https://github.com/AI-for-anyone/loop-now/issues">Issues</a>
</p>

<div align="center">

**English** · [简体中文](README.zh-CN.md)

</div>

<a id="quick-start"></a><a id="快速开始"></a>

# Loop Now

Loop Now is a local, source-available workspace where your coding agents work as a team. Each Agent keeps its own folder,
conversation and tools; a Manager hands out tasks that run step by step — or in parallel — with review loops you can watch.
Agents run on the CLIs you already use — Claude Code, Codex, Pi and more — with your own logins. Everything stays on your
computer, and you can pick it up from your phone.

- 🤝 **Bring the agents you already pay for.** Claude Code, Codex, Pi, Antigravity, Grok, any ACP command.
- 🧭 **Tasks you can watch.** A Manager writes the workflow; every step runs in its own git worktree, then opens a PR.
- 📱 **From anywhere.** Pair your phone with a QR code; your computer gets its own `https://<id>.loop-now.app`.
- 🧩 **Built to extend.** Plugins hook into the platform: events, approvals, accounts, notifications — one versioned package.

### Download the desktop app

macOS on Apple silicon. One DMG holds the server and the console; install the agent CLIs you want to use (Claude Code,
Codex, Pi…) as you would for your terminal.

**[Download the latest Loop Now for Mac →](https://github.com/AI-for-anyone/loop-now/releases/latest)** (`loop-now-desktop-<version>-mac-arm64.dmg`)

The app is signed and notarized by Apple: double-click it like any downloaded Mac app. (Up to v0.3.9 it was not notarized;
on the first launch of those versions open **System Settings › Privacy & Security** and click **Open Anyway**.)

<a id="install-with-your-agent"></a>

### Install with your agent

Already using Claude Code, Codex or another coding agent? Paste this into it and let it do the install:

```text
Read https://github.com/AI-for-anyone/loop-now/blob/main/docs/install.md
and follow the instructions to install Loop Now on this computer.
Ask me before replacing anything or using sudo,
and tell me what to click when macOS asks.
```

The agent picks the desktop app or the server bundle for your computer, checks the download against `SHA256SUMS`, starts it
and tells you the console address. [docs/install.md](docs/install.md) is written for agents; you can read it too.

### Run the server bundle (macOS or Linux)

```sh
# PLATFORM: darwin-arm64, darwin-amd64, linux-amd64 or linux-arm64
V=0.10.1; PLATFORM=linux-amd64
BASE=https://github.com/AI-for-anyone/loop-now/releases/download
curl -fLO "$BASE/v$V/loop-now-$V-$PLATFORM.tar.gz"
tar -xzf loop-now-$V-$PLATFORM.tar.gz && cd loop-now-$V-$PLATFORM
LOOP_NOW_WORK_ROOT=/var/lib/loop-now ./loop-server
# then open http://127.0.0.1:8780/
```

The bundle carries its own Node; the machine needs Git and the agent CLIs you want to use. Details: [Setup](#docs).

<a id="phone-app"></a>

### Phone app

**Android: [download the app (APK) →](https://github.com/AI-for-anyone/loop-now/releases/latest/download/LoopNow-android.apk)**
(`LoopNow-android.apk`; this link is always the newest release)

1. Open the APK on the phone and install it. Android asks once to allow installs from your browser or files app.
2. Sign in with your email (or Google, GitHub): the same Loop Now account as on your computer.
3. On the computer, turn on **Global settings › Remote access › Allow access from phones**. The app lists your computers;
   tap an online one to open its console.

A phone with an earlier test build of the app must uninstall it once first: Android refuses an update signed with a
different key ("App not installed").

**iPhone:** the app is coming. Until then, use the phone's browser: scan the pairing QR code, or sign in at
[loop-now.app/computers](https://loop-now.app/computers).

<a id="use-cases"></a>

## 🎬 What you can do

Real recordings of a demo project. Type these to your Manager Agent — or to any Agent — in the console.

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/readme/scenes/01-task-fork-join.gif" width="100%" alt="The Manager turns one request into a task; backend and web run in parallel, merge, get reviewed and merged">
<p><strong>One sentence becomes a task.</strong><br><em>"Add a 'pin note' feature. Backend and web in parallel, then review, then open a PR."</em><br>Two branches work at the same time in their own worktrees, merge at a join step, go through review and a fix, and land.</p>
</td>
<td width="50%" valign="top">
<img src="docs/readme/scenes/02-background.gif" width="100%" alt="Tests run in the background; the Agent follows up with what failed">
<p><strong>Long work in the background.</strong><br><em>"Run the test suite in the background and tell me what fails."</em><br>The reply ends while the tests run; when they finish, the Agent comes back with the result on its own.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/readme/scenes/03-file-card.gif" width="100%" alt="An Agent makes an animated HTML page; clicking its file card opens it in a sandboxed tab">
<p><strong>Files you can open.</strong><br><em>"Make an animated HTML page of a pelican riding a bike."</em><br>What an Agent writes shows as a card; one click opens it in a sandboxed tab.</p>
</td>
<td width="50%" valign="top">
<img src="docs/readme/scenes/04-phone.gif" width="100%" alt="Pairing a phone, then chatting and approving requests from it">
<p><strong>Your phone, paired in seconds.</strong><br>Scan the QR code, then chat, follow tasks and approve an Agent's requests from the phone.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/readme/scenes/05-switch-runtime.gif" width="100%" alt="Switching an Agent from Claude Code to Codex mid-conversation; the conversation is handed over">
<p><strong>Switch who does the work.</strong><br>Move a conversation from Claude Code to Codex at any message; everything said so far goes along. You can also import a conversation you started in Claude Code or Codex.</p>
</td>
<td width="50%" valign="top">
<img src="docs/readme/overview.png" width="100%" alt="Loop Now overview: run state of every Agent, a request waiting for approval, a background job and today's token usage">
<p><strong>See everyone at a glance.</strong><br>Who is working, who waits for you, what runs in the background, and today's token usage.</p>
</td>
</tr>
</table>

<a id="why-loop-now"></a>

## ✨ Why Loop Now

### 1. Bring your own agents

An Agent runs on one of these, and you can switch at any message — the conversation comes along:

<p><img src="docs/readme/runtimes-logos.png" width="640" alt="Runs on Claude Code, Codex, Antigravity, Grok and Pi"></p>

| Runtime | How it runs |
| --- | --- |
| **Claude Code, Codex, Pi** | The CLI installed on your computer, with your own login, subscription and configuration (Pi's providers and models are the ones your Pi has). Loop Now never reads or stores the login. |
| **Antigravity, Grok, any ACP command** | Through the Agent Client Protocol, with the CLI's own login. |

<p align="center"><img src="docs/readme/runtimes.png" width="100%" alt="The 'who runs it' picker in the message box, after a hand-over from Claude Code to Codex"></p>

- **Your own configuration, or a clean one.** **Use my own CLI configuration** lets an Agent on a CLI load your settings,
  `CLAUDE.md`, plugins, skills and MCP servers, exactly as in your terminal; off, it gets only what Loop Now gives it.
- **Permission modes.** *Supervised*, *Auto-accept edits*, *Auto* or *Full access*. Requests to approve show as cards in the
  conversation, on any device.
- **Your own Chrome.** With **Can use Chrome**, Agents of every CLI open pages, read, click and type in your Chrome through
  Loop Now's extension, which finds the desktop app by itself, in one "Loop Now" tab group, asking you before each action
  ([guide](docs/guide/browser.md)).
- **Background work, visible.** Long commands and sub-agents an Agent starts in the background are listed, can be stopped,
  and the Agent follows up when they end.
- **Write with AI.** Draft an Agent's Prompt with the CLI of your choice.

### 2. Tasks you can watch, with a real git workflow

A Manager Agent turns a request into a **task**: a workflow of steps, each done by an Agent, with labelled ways forward
("approved", "needs a fix") and bounded review loops. The workflow is frozen when the task starts, so it runs the way you
approved it.

| | |
| --- | --- |
| **A worktree per task** | A task on a git repository gets its own worktree and branch; any other folder is copied and only read, with results saved as artifacts. Cleanup removes the worktree only when nothing would be lost. |
| **Parallel steps** | Fork a workflow into branches that run at the same time, each in its own worktree; the join step merges them and resolves conflicts. |
| **Clean steps** | Every step starts from a clean conversation with a prompt written for that step — no long chat history to re-read on every call. |
| **One PR per task** | Steps commit and push to the task branch; a final step can open the PR, wait for CI and merge it — whatever the Manager writes into the workflow. |
| **Everything on record** | Each step's conversation, tool calls, timing, token usage, questions and artifacts stay with the task. |

<p align="center"><img src="docs/readme/task.png" width="100%" alt="A Loop Now task: two branches ran in parallel in their own worktrees, merged at a join step, then went through review and a fix loop"></p>

### 3. From anywhere, on your phone

Turn on **Global settings › Remote access › Access from phones**, sign in to a Loop Now account, and your computer gets a
public address `https://<id>.loop-now.app` through a Cloudflare Tunnel. Scan the pairing QR code with your phone and you're in:
chat, approve requests, follow tasks — live. On Android, the [phone app](#phone-app) lists your computers and can notify
you of approvals, questions and finished tasks.

- Only paired devices get in; each can be removed at once, and one unused for 30 days must pair again.
- The console and your conversations go phone → Cloudflare → your computer. The relay at `relay.loop-now.app` handles
  the account, the tunnel and the address; it never sees console traffic or device sessions.
- Your computer must keep Loop Now running. On this computer itself, the console needs no sign-in.

<p align="center"><img src="docs/readme/phone.png" width="100%" alt="Pair a phone with a QR code, then approve an Agent's request from the phone"></p>

### 4. Built to extend: plugins

A plugin is one directory whose `package.json` is the manifest. It runs in a Node plugin host next to the server and
extends the platform itself:

- **subscribe to events** — a reply ended, a message arrived, a task moved on;
- **hook in** — block, change or claim what happens (for example a console command), or just observe;
- **keep state and secrets**, with a settings form generated from the plugin's JSON Schema;
- **bring accounts and channels** — for example connect an external identity, or deliver notifications;
- **call the platform API** with a token scoped to the permissions you approved.

Install once, then enable per project. Official plugins include a webhook that POSTs Inbox events to your URL. Tools for
Agents come from the Skills library and from each CLI's own configuration, not from plugins.
Read the [plugin guide](https://loop-now.app/plugins/) and the [specification](plugins/SPEC.md).

<a id="docs"></a>

## 🛠 Setup and technical documentation

Full guides: **[loop-now.app](https://loop-now.app/)** —
[getting started](https://loop-now.app/guide/getting-started),
[concepts](https://loop-now.app/guide/concepts),
[architecture](https://loop-now.app/guide/architecture),
[configuration](https://loop-now.app/reference/configuration).

### Desktop app

- **Install:** open the DMG, drag Loop Now into Applications and open it. The app is signed and notarized by Apple (up to
  v0.3.9 the first launch needs **System Settings › Privacy & Security › Open Anyway**).
- **Running:** a Loop Now icon sits in the menu bar. Closing the window keeps the server and the Agents running; **Quit** in
  the menu stops everything.
- **Command line:** install `loopctl` from the menu bar icon › **Install Command Line Tool…** or **Global settings ›
  Command line tool** (asks for your password once). External identities connect through a local TLS port: menu bar icon ›
  **External Identity Connection…**.
- **Data:** database and daily backups in `~/Library/Application Support/Loop Now/default/data`, Agent folders in
  `/Users/Shared/loop-now-desktop/default`, logs in `~/Library/Logs/Loop Now/default`.
- **Updating:** releases after v0.3.9 update themselves. When a new version is out, the menu bar icon and the console's
  sidebar offer **Download and Update**; nothing is downloaded until you choose it. The sidebar then shows how far the
  download has got and says *Version X downloaded — restart to update*. It installs when you choose **Restart and Update**
  (if Agents or task steps are working, Loop Now first says how many the restart interrupts) or when you next quit; Loop
  Now never restarts by itself. To have new versions downloaded in the background as soon as they are out, turn on
  **Download and Install Updates Automatically** (menu bar icon, or **Global settings › App updates**; off unless you turn
  it on). Before the new version changes the database, it copies it next to the daily backups, so the version before can
  open the copy. Up to v0.3.9: quit, replace the app with the new DMG's copy, open it; data is kept.

### Server bundle (macOS, Linux)

Each release has `loop-now-<version>-<platform>.tar.gz` for `darwin-arm64`, `darwin-amd64`, `linux-amd64`, `linux-arm64`,
with `loop-server` (console built in), `loopctl`, the plugin host, the official plugins and Node 24.21.

```sh
# check the download (Linux: sha256sum -c --ignore-missing SHA256SUMS)
shasum -a 256 -c --ignore-missing SHA256SUMS
# unpack with tar; Finder quarantines the files on macOS
tar -xzf loop-now-<version>-<platform>.tar.gz
export LOOP_NOW_DATA_DIR="$HOME/.loop_now"
export LOOP_NOW_WORK_ROOT=/var/lib/loop-now   # macOS: /Users/Shared/loop-now
./loop-server        # console at http://127.0.0.1:8780/
```

The work root must be outside your home directory, with no `AGENTS.md` or `CLAUDE.md` above it, so Agents do not inherit
unrelated instructions. Credentials are stored in plaintext in the data directory: protect it and its backups.

### Docker Compose

```sh
docker compose up --build -d      # console at http://localhost:5173
```

Ports are published on `127.0.0.1` only. The `loopdata` volume holds the database, Agent folders and sessions;
`docker compose down -v` deletes it. Containers do not see host folders or share CLI logins unless you mount them.

### From source

Go 1.27+, Node.js 24.21.0 / npm 11.19.0, Git, and the agent CLIs you want to use. Build the server with its matching
`loopctl`, then the console:

```sh
git clone --depth 1 https://github.com/AI-for-anyone/loop-now.git && cd loop-now
go build -o bin/loop-server ./cmd/loop-server
go run ./cmd/loopctl-dist -version "$(bin/loop-server version)" \
  -out "$PWD/.local-build/loopctl-dist"
LOOP_NOW_LOOPCTL_DIST_DIR="$PWD/.local-build/loopctl-dist" bin/loop-server
# in another terminal; console at http://localhost:5173
cd web && ./bin/npm24 ci && ./bin/npm24 run dev
```

The [getting started guide](https://loop-now.app/guide/getting-started) covers the work root, the agent
CLIs and every variable.

### How it fits together

```mermaid
flowchart LR
    Phone[Phone / other device] -->|Cloudflare Tunnel| Server
    UI[Web console / desktop app] <-->|HTTP and SSE| Server[Go server]
    Server <--> DB[(SQLite)]
    Server -->|RPC / stdio| Runtimes[Pi · Claude Code · Codex · ACP CLIs]
    Server <-->|stdio| Host[Node plugin host]
    Server -.->|sign-in, tunnel| Relay[relay.loop-now.app]
```

| Source | Purpose |
| --- | --- |
| [`internal/server/`](internal/server/) | Go API, scheduling, tasks, storage and the Agent runtimes |
| [`web/`](web/) | React, TypeScript and Vite console |
| [`desktop/`](desktop/) | Electron desktop app |
| [`cmd/loopctl/`](cmd/loopctl/) | JSON CLI for Agents and external identities |
| [`plugins/`](plugins/) | Plugin specification, host, SDK and official plugins |
| [`api/`](api/) | OpenAPI contracts for the console and Agents |

### Boundaries

Loop Now is an early-stage personal edition: one person, one computer.

- On this computer the console needs no sign-in; keep it on loopback. Other devices come in only through Remote access, as
  paired devices.
- Agents run local commands as your operating-system user. A task folder is not a security sandbox; choose permission modes
  and plugins you trust.
- Model and tool providers still receive what you send them.
- Restarting or updating interrupts running replies; **Restart and Update** says how many before it restarts.

## 🤝 Contributing

Issues and pull requests are welcome. Read [AGENTS.md](AGENTS.md) for the working rules (English first, the API is defined in
`api/*.yaml`, a change's notes go in its pull request description) and the
[contributing guide](https://loop-now.app/reference/contributing).
Loop Now is built with Loop Now: its own Agents plan, build, verify and merge most changes.

### License

Loop Now is licensed under [MITNC-1.0](LICENSE) (MIT + NO CLAUDE). Bundled third-party components such as Node.js keep their own licenses.

## Star History

<a href="https://www.star-history.com/#AI-for-anyone/loop-now&Date">
  <img src="https://api.star-history.com/svg?repos=AI-for-anyone/loop-now&type=Date" width="600" alt="Star history of Loop Now">
</a>
