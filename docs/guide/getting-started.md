---
title: Install Loop Now and run your first coding agent
titleTemplate: false
description: Choose the Mac app, a Linux or macOS server bundle, or a source build. Connect an installed coding CLI and run your first hello world task.
---

# Getting started

Run Loop Now as the **desktop app** (macOS Apple Silicon, nothing else to install), from a **server release bundle** (Linux and macOS), or from a **source installation**; the [README](https://github.com/AI-for-anyone/loop-now#getting-started) also covers Docker Compose. macOS Apple Silicon is the primary validated environment. Some components target Linux, but equivalent full-system coverage is not yet established; the Lark user CLI runtime is currently macOS arm64 only.

::: warning Early-stage personal edition
Loop Now targets a single local server. The console has no login and is intended for loopback access. Model and tool providers may still receive data when you use their services.
:::

## Desktop app (macOS Apple Silicon)

One DMG carries the server, the console and Node; install the agent CLIs you want to use (Claude Code, Codex, Pi…) as you would for your terminal.

1. Download `loop-now-desktop-<version>-mac-arm64.dmg` from [Releases](https://github.com/AI-for-anyone/loop-now/releases/latest), open it and drag Loop Now into Applications.
2. First launch: the app is signed and notarized by Apple, so it opens like any downloaded Mac app; macOS only asks once whether to open an app from the internet. Releases up to v0.3.9 were not notarized: for those, macOS says it cannot verify the developer; open System Settings › Privacy & Security, find the Security section and click "Open Anyway"; the prompt does not return.
3. A Loop Now icon appears in the menu bar and the window shows the console. Closing the window keeps the server and the agents running in the background; choose "Quit" from the menu bar icon to stop everything.

Where the data lives: the database and daily backups are in `~/Library/Application Support/Loop Now/default/data`, agent workspaces in `/Users/Shared/loop-now-desktop/default`, logs in `~/Library/Logs/Loop Now/default`. By default the desktop app never touches the source installation's `~/.loop_now` or `/Users/Shared/loop-now`, so both can coexist; to take a source installation over, see [below](#moving-to-the-desktop-app). To try it with a separate data set, start it with a profile: `open -a "Loop Now" --args --profile=trial`.

Updating: releases after v0.3.9 update themselves. When a new version is out, the menu bar icon and the console's sidebar offer "Download and Update"; nothing is downloaded until you choose it. The sidebar then shows how far the download has got and, once it is done, says "Version X downloaded — restart to update". It installs when you choose "Restart and Update" (if Agents or task steps are working, Loop Now first says how many the restart interrupts and asks) or when you next quit Loop Now; it never restarts by itself. To have new versions downloaded in the background as soon as they are out, turn on "Download and Install Updates Automatically" (menu bar icon, or Global settings › App updates; it is off unless you turn it on). Only releases signed with Loop Now's Developer ID update this way; local builds keep pointing to the download page. Before a new version's first start changes the database, the databases are copied into `data/backups/<time>` next to the daily backups, so the version before can open them again. Up to v0.3.9: quit Loop Now, replace the app in Applications with the new DMG's copy and open it again; data is kept.

Agents in the desktop app run on the CLIs installed on this computer (Claude Code, Codex, Pi, Antigravity, Grok), each with its own login; CLI accounts and plugins are configured in the console exactly as in a source installation. The external TLS port used by external identities and `loopctl` is opened automatically on this computer only (127.0.0.1; the port is chosen by the system the first time and kept afterwards), with a self-signed certificate the server maintains itself. Menu bar icon › "External Identity Connection…" shows the address, the certificate location and the command that stores a token in `loopctl` (`loopctl config set default --server https://127.0.0.1:<port> --ca-file "<certificate>" --token-stdin`), with a copy button; tokens are issued under "External Identities" in the console. Connections from other machines are not accepted yet.

### Moving over from a source installation {#moving-to-the-desktop-app}

The desktop app can take over a source installation's data and keep using its work root, so agent workspaces and sessions stay where they are.

1. Stop the source installation's server and quit Loop Now (menu bar icon › Quit). The two must not run on the same directories at the same time.
2. If you have opened the desktop app before, it already has a database, and the import does not write over one. Move it aside:

   ```sh
   mv "$HOME/Library/Application Support/Loop Now/default/data" "$HOME/Library/Application Support/Loop Now/default/data.before-import"
   ```

3. Import the old database into the desktop app's data directory with `loop-server` from the darwin-arm64 [server release bundle](#server-release-bundle-linux-macos) of the same version. Bring the old database to the last PostgreSQL migration first; v0.1.0 is not there yet (see [Moving from a PostgreSQL-based release](#moving-from-a-postgresql-based-release), step 1):

   ```sh
   cd loop-now-<version>-darwin-arm64
   LOOP_NOW_DATA_DIR="$HOME/Library/Application Support/Loop Now/default/data" \
   LOOP_NOW_DATABASE_URL='<old database URL>' \
   ./loop-server import-postgres
   ```

4. In `~/Library/Application Support/Loop Now/desktop.json`, give the default profile the source installation's work root and context directory: its `LOOP_NOW_WORK_ROOT` and `LOOP_NOW_CONTEXT_DIR`, shown here with their defaults. Without `contextDir`, the project and global context folders would come up empty. Paths must be absolute; if the file already exists, add the `profiles` entry to it instead of replacing it:

   ```sh
   mkdir -p "$HOME/Library/Application Support/Loop Now"
   cat > "$HOME/Library/Application Support/Loop Now/desktop.json" <<EOF
   {"profile": "default", "profiles": {"default": {"workRoot": "/Users/Shared/loop-now", "contextDir": "$HOME/.loop_now"}}}
   EOF
   ```

5. Open Loop Now. The profile line in the menu bar icon shows the directories in use, marked where desktop.json set them; the work root should be `/Users/Shared/loop-now`.

The import leaves the old database unchanged. A source installation already on v0.2.0 or later keeps its data in SQLite and needs no import: skip steps 2 and 3 and also set `dataDir` to its data directory (`$HOME/.loop_now` by default).

Continue with [Give your first agent a job](#give-your-first-agent-a-job).

## Server release bundle (Linux / macOS)

Each release also carries a server bundle per platform, `loop-now-<version>-<platform>.tar.gz` for `darwin-arm64`, `darwin-amd64`, `linux-amd64` and `linux-arm64`. It holds `loop-server` with the console built in, `loopctl`, the plugin host, the official plugins and its own Node 24.21.0, so the machine needs Git and the agent CLIs you want to use.

1. Download your platform's bundle and `SHA256SUMS` from [Releases](https://github.com/AI-for-anyone/loop-now/releases/latest), then check the download:

   ```sh
   sha256sum -c --ignore-missing SHA256SUMS        # Linux
   shasum -a 256 -c --ignore-missing SHA256SUMS    # macOS
   ```

2. Unpack it with `tar` in a terminal. On macOS, unpacking it in Finder marks the files as downloaded from the internet, and Gatekeeper then blocks the unsigned binaries.

   ```sh
   tar -xzf loop-now-<version>-<platform>.tar.gz
   cd loop-now-<version>-<platform>
   ```

3. Set the data directory and the work root, then start the server. The work root follows the same rules as in a source installation and is created the same way ([step 2](#configure-the-server)):

   ```sh
   export LOOP_NOW_DATA_DIR="$HOME/.loop_now"
   export LOOP_NOW_WORK_ROOT='/var/lib/loop-now'   # macOS: /Users/Shared/loop-now
   ./loop-server
   ```

4. Open **[http://127.0.0.1:8780/](http://127.0.0.1:8780/)**. The console is served at the root of the server's port; there is no separate console process.

The bundled Node is used automatically; `LOOP_NOW_NODE_BIN` still takes precedence when set. The agent CLIs are found on your login shell's `PATH`. Credentials are stored in plaintext in the data directory; protect it and its backups. To update, stop the server, unpack the new bundle and start its `loop-server` with the same `LOOP_NOW_DATA_DIR` and `LOOP_NOW_WORK_ROOT`, then delete the old directory.

Continue with [Give your first agent a job](#give-your-first-agent-a-job).


## Source installation

### 1. Prepare dependencies

A source installation runs **one binary** (`loop-server`) on **Node.js 24** (the plugin host runs on it) with **one data directory** (`~/.loop_now` by default). There is no separate database or cache to install. Building it needs:

| Dependency | Repository baseline |
| --- | --- |
| Go | 1.27 or later |
| Node.js / npm | **24.21.0 / 11.19.0**; Web scripts check these exact versions |
| Agent CLIs | At least one of Claude Code, Codex, Pi (1.5.1 or later), Antigravity, Grok, installed and signed in on your own |
| Other tools | Git |

With the required Node and npm active:

```sh
# for example Pi, with its own installer; then sign in to a model provider
curl -fsSL https://pi.dev/install.sh | sh
pi auth login <provider>

git clone --depth 1 --branch main https://github.com/AI-for-anyone/loop-now.git
cd loop-now
```

### 2. Configure the server {#configure-the-server}

Run the following from the repository root:

```sh
export LOOP_NOW_NODE_BIN="$(command -v node)"
```

::: danger Plaintext credentials
The server keeps its database and daily backups in the data directory, `~/.loop_now` of the server user by default (`LOOP_NOW_DATA_DIR` changes it), and creates the database on first start. Credentials are stored in plaintext in that database; protect the data directory and its backups. The server reads process environment variables; it does not automatically load an `.env` file.
:::

Choose a persistent working directory **outside your home directory**, with no `AGENTS.md` or `CLAUDE.md` in its ancestor directories. This prevents the agents from inheriting unrelated host instructions. For a fresh installation, the default is `/Users/Shared/loop-now` on macOS or `/var/lib/loop-now` on Linux:

::: code-group
```sh [macOS]
export LOOP_NOW_WORK_ROOT='/Users/Shared/loop-now'
sudo mkdir -p "$LOOP_NOW_WORK_ROOT"
sudo chown "$(id -u):$(id -g)" "$LOOP_NOW_WORK_ROOT"
chmod 700 "$LOOP_NOW_WORK_ROOT"
```
```sh [Linux]
export LOOP_NOW_WORK_ROOT='/var/lib/loop-now'
sudo mkdir -p "$LOOP_NOW_WORK_ROOT"
sudo chown "$(id -u):$(id -g)" "$LOOP_NOW_WORK_ROOT"
chmod 700 "$LOOP_NOW_WORK_ROOT"
```
:::

### 3. Build and start the backend

Build the server and its matching `loopctl` distribution together:

```sh
mkdir -p bin
go build -o bin/loop-server ./cmd/loop-server
loop_version="$(bin/loop-server version)"
go run ./cmd/loopctl-dist -version "$loop_version" -out "$PWD/.local-build/loopctl-dist"

export LOOP_NOW_LOOPCTL_DIST_DIR="$PWD/.local-build/loopctl-dist"
bin/loop-server
```

Startup checks dependencies, applies pending database migrations, and creates the default organization and project. The API listens on `127.0.0.1:8780`. A data directory serves one server at a time; when updating, preserve the data directory and the working directory.

Plugins need the Node plugin host, built from `plugins/` (Node 24.21.0). The server runs it only when `LOOP_NOW_PLUGIN_HOST_ENTRY` is set, and offers the official plugins as the `builtin` install source when `LOOP_NOW_PLUGIN_OFFICIAL_DIR` is set:

```sh
(cd plugins && npm ci --ignore-scripts && npm run build)
export LOOP_NOW_PLUGIN_HOST_ENTRY="$PWD/plugins/host/dist/main.js"
export LOOP_NOW_PLUGIN_OFFICIAL_DIR="$PWD/plugins/official"
```

Agents draw with a small Node program, built from `drawing-helper/`. The server runs it when `LOOP_NOW_DRAWING_HELPER` is set:

```sh
(cd drawing-helper && npm ci --ignore-scripts && npm run build -- --with-fonts)
export LOOP_NOW_DRAWING_HELPER="$PWD/drawing-helper/dist/main.js"
```

Set these before starting `bin/loop-server`. `dist/main.js` is a single self-contained file and can be copied elsewhere. Optional tool integrations may require their own dependencies and credentials.

#### Moving from a PostgreSQL-based release

Releases before the SQLite edition, up to v0.1.0, stored their data in PostgreSQL and Redis. To bring an installation over:

1. The import needs the database at the last PostgreSQL migration, which v0.1.0 has not reached. Check out the tag `pg-final` (the last PostgreSQL-based commit), build it, start it once with your existing configuration so its migrations finish, then stop it.
2. With `LOOP_NOW_DATA_DIR` pointing at a data directory that has no database yet, run `loop-server import-postgres` with `LOOP_NOW_DATABASE_URL` set to the old database. It copies everything in one consistent snapshot, checks row counts and integrity, and prints each table's row count. On any failure it leaves nothing behind and never changes the old database.
3. Keep `LOOP_NOW_WORK_ROOT` as it was and start the new server on that data directory. Redis is no longer used.

### 4. Start the console

In a second terminal, from the repository root, with Node 24.21.0 and npm 11.19.0 active:

```sh
cd web
export LOOP_NOW_WEB_NODE_BIN="$(dirname "$(command -v node)")"
./bin/npm24 ci
./bin/npm24 run dev
```

Open **[http://localhost:5173](http://localhost:5173)**. The default API address is already configured. For a different address, see [`web/.env.example`](https://github.com/AI-for-anyone/loop-now/blob/main/web/.env.example).

## Give your first agent a job

The first time the console opens with no Agents, **Get started** opens by itself (and stays in the account menu until it is done): it checks that one AI coding tool (CLI) is ready, with the commands to install or log in to one, then offers one sentence to send, “Set up my first project and run a hello world” (Tab fills it in). That creates a global Agent, Guide, which creates a project with a Manager and has the Manager run a hello world task; each step asks you to approve it first, and the page the task writes opens in the console. To do the same by hand:

1. Check **Global settings › AI coding tools**: it shows the CLIs Loop Now found and how to install or sign in to the others.
2. Create an Agent, pick who runs it and its model, and add instructions or Skills.
3. Add any repositories or files it needs. Enable plugins and grant tool access explicitly.
4. Start a conversation. For images, choose a model that supports image input.
5. When you want collaboration, add specialist agents and designate a project Manager.

Start with one agent and a small task before adding a longer workflow. Next, read [Concepts](/guide/concepts) to understand how organization, projects, agents, Inbox, and tasks fit together.

Two worked examples to copy: [Codex reviews what Claude Code wrote](/guide/claude-code-codex-review) and [two agents work on one repository in parallel](/guide/parallel-agents-git-worktree).
