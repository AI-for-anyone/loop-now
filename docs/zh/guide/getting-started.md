---
title: 安装 Loop Now，跑通第一个编程 Agent
titleTemplate: false
description: 从 Mac 桌面版、Linux 或 macOS 服务端包和源码安装中选一种，检查本机的 Claude Code 或 Codex，再让向导带你跑通第一个任务。
---

# 快速上手

可以用**桌面版**（macOS Apple Silicon，什么都不用另装）、**服务端发行包**（Linux、macOS），也可以**从源码安装**；Docker Compose 一体化启动见 [README](https://github.com/AI-for-anyone/loop-now/blob/main/README.zh-CN.md#开始使用)。macOS Apple Silicon 是主要验证环境，部分组件支持 Linux，但尚未建立等效的整系统覆盖；飞书用户 CLI 运行时目前仅支持 macOS arm64。

::: warning 早期个人版
Loop Now 面向本地单实例。控制台没有登录功能，应通过本机回环地址访问。使用模型或工具供应商时，相关数据仍会发送给对应服务。
:::

## 桌面版（macOS Apple Silicon） {#desktop-app-macos-apple-silicon}

一个 DMG 里带着服务端、控制台和 Node；想用哪些 Agent CLI（Claude Code、Codex、Pi……），就像平时在终端里用那样自己装上。

1. 从 [Releases](https://github.com/AI-for-anyone/loop-now/releases/latest) 下载 `loop-now-desktop-<版本>-mac-arm64.dmg`，打开后把 Loop Now 拖进"应用程序"。
2. 第一次打开：应用经过 Apple 签名和公证，像别的下载来的 Mac 应用一样打开；macOS 只会问一次是否打开来自互联网的应用。v0.3.9 及更早的版本没有公证，macOS 会提示无法验证开发者：到"系统设置 › 隐私与安全性"，在"安全性"一栏点"仍要打开"，之后不再提示。
3. 启动后菜单栏出现 Loop Now 图标，窗口里就是控制台。关掉窗口，服务端和 Agent 仍在后台运行；要彻底停止，从菜单栏图标选"退出"。

数据在哪：数据库和每日备份在 `~/Library/Application Support/Loop Now/default/data`，Agent 工作区在 `/Users/Shared/loop-now-desktop/default`，日志在 `~/Library/Logs/Loop Now/default`。桌面版默认不使用源码安装的 `~/.loop_now` 和 `/Users/Shared/loop-now`，两种安装可以并存；要接过源码安装，见[下文](#moving-to-the-desktop-app)。要用一套独立的数据试用，带参数启动：`open -a "Loop Now" --args --profile=trial`。

更新：v0.3.9 之后的版本会自己更新。有新版本时，菜单栏图标和控制台侧边栏会提示，并给出"下载并更新"；你点了才下载。侧边栏会显示下载进度，下好后提示"新版本 X 已下载，重启后更新"。你点"重启并更新"（有 Agent 或任务步骤在干活时，会先说重启会打断几个并让你确认）或下次退出 Loop Now 时才安装；它绝不自己重启。想让新版本一出来就在后台自动下载，就打开"自动下载并安装更新"（菜单栏图标，或全局设置 › 应用更新；默认关）。只有用 Loop Now 的 Developer ID 签名的正式版会这样更新；本地编译的版本照旧只打开下载页。新版本第一次启动、改数据库之前，会先把数据库复制到每日备份旁边的 `data/backups/<时间>`，旧版本能再打开这份副本。v0.3.9 及更早：退出 Loop Now，用新的 DMG 替换"应用程序"里的 app，再打开，数据保留。

桌面版里的 Agent 用这台电脑上装好的 CLI 来跑（Claude Code、Codex、Pi、Antigravity、Grok），各用各自的登录；CLI 账号、插件都在控制台里配置，和源码安装相同。外部身份和 `loopctl` 用的对外 TLS 端口桌面版会自动开在本机（127.0.0.1，端口第一次由系统选、之后沿用），证书是服务端自己维护的自签证书。菜单栏图标 › "外部身份连接方式…" 显示地址、证书位置和把令牌配进 `loopctl` 的命令（`loopctl config set default --server https://127.0.0.1:<端口> --ca-file "<证书>" --token-stdin`），可以一键复制；令牌在控制台的"外部身份"里签发。目前只接受本机的连接。

### 从源码安装迁移到桌面版 {#moving-to-the-desktop-app}

桌面版可以接过源码安装的数据并沿用它的工作根，Agent 的工作区和会话都留在原处。

1. 停掉源码安装的服务端，退出 Loop Now（菜单栏图标 › 退出）。两者不能同时在同一套目录上运行。
2. 如果之前打开过桌面版，它已经有了自己的库，导入不会覆盖已有的库。先把它挪开：

   ```sh
   mv "$HOME/Library/Application Support/Loop Now/default/data" "$HOME/Library/Application Support/Loop Now/default/data.before-import"
   ```

3. 用同一版本 darwin-arm64 [服务端发行包](#server-release-bundle-linux-macos)里的 `loop-server`，把旧库导入桌面版的数据目录。导入前旧库要先迁移到 PostgreSQL 版的最后一个迁移，v0.1.0 还没有到（见[从基于 PostgreSQL 的版本迁移](#moving-from-a-postgresql-based-release)第 1 步）：

   ```sh
   cd loop-now-<版本>-darwin-arm64
   LOOP_NOW_DATA_DIR="$HOME/Library/Application Support/Loop Now/default/data" \
   LOOP_NOW_DATABASE_URL='<旧库地址>' \
   ./loop-server import-postgres
   ```

4. 在 `~/Library/Application Support/Loop Now/desktop.json` 里给默认配置指定源码安装原来的工作根和上下文目录，也就是它的 `LOOP_NOW_WORK_ROOT` 和 `LOOP_NOW_CONTEXT_DIR`（下面写的是默认值）。不指定 `contextDir`，项目与全局上下文文件夹会是空的。路径要写绝对路径；文件已经存在时，把 `profiles` 一项加进去，不要整个覆盖：

   ```sh
   mkdir -p "$HOME/Library/Application Support/Loop Now"
   cat > "$HOME/Library/Application Support/Loop Now/desktop.json" <<EOF
   {"profile": "default", "profiles": {"default": {"workRoot": "/Users/Shared/loop-now", "contextDir": "$HOME/.loop_now"}}}
   EOF
   ```

5. 打开 Loop Now。菜单栏图标里的配置一行会显示实际用的目录，并标出哪些由 desktop.json 指定；工作根应是 `/Users/Shared/loop-now`。

导入不会改动旧库。源码安装如果已经是 v0.2.0 或更新的版本，数据本来就在 SQLite 里，不需要导入：跳过第 2、3 步，同时把 `dataDir` 指到它的数据目录（默认 `$HOME/.loop_now`）。

接下来看[给第一个 Agent 派活](#give-your-first-agent-a-job)。

## 服务端发行包（Linux / macOS） {#server-release-bundle-linux-macos}

每个版本在 Releases 里还有各平台的服务端发行包 `loop-now-<版本>-<平台>.tar.gz`，平台有 `darwin-arm64`、`darwin-amd64`、`linux-amd64`、`linux-arm64`。包里有内嵌控制台的 `loop-server`、`loopctl`、插件宿主、官方插件，以及随包的 Node 24.21.0，机器上要有 Git 和你想用的 Agent CLI。

1. 从 [Releases](https://github.com/AI-for-anyone/loop-now/releases/latest) 下载对应平台的包和 `SHA256SUMS`，校验下载：

   ```sh
   sha256sum -c --ignore-missing SHA256SUMS        # Linux
   shasum -a 256 -c --ignore-missing SHA256SUMS    # macOS
   ```

2. 在终端里用 `tar` 解开。macOS 上如果在访达里解开，文件会被标记为来自互联网，未签名的程序会被 Gatekeeper 拦下。

   ```sh
   tar -xzf loop-now-<版本>-<平台>.tar.gz
   cd loop-now-<版本>-<平台>
   ```

3. 设置数据目录和工作根后启动服务端。工作根的要求和创建方法与源码安装相同（见[第 2 步](#configure-the-server)）：

   ```sh
   export LOOP_NOW_DATA_DIR="$HOME/.loop_now"
   export LOOP_NOW_WORK_ROOT='/var/lib/loop-now'   # macOS 用 /Users/Shared/loop-now
   ./loop-server
   ```

4. 打开 **[http://127.0.0.1:8780/](http://127.0.0.1:8780/)**。控制台就在服务端口的根路径，不需要另起控制台。

随包的 Node 会自动使用；设置了 `LOOP_NOW_NODE_BIN` 时仍以变量为准。Agent CLI 从你登录 shell 的 `PATH` 上找。凭证以明文保存在数据目录里，请保护好数据目录和备份。升级时停掉服务端，解开新版本的包，用同样的 `LOOP_NOW_DATA_DIR` 和 `LOOP_NOW_WORK_ROOT` 启动新目录里的 `loop-server`，然后删掉旧目录。

接下来看[给第一个 Agent 派活](#give-your-first-agent-a-job)。


## 从源码安装 {#source-installation}

### 1. 准备依赖

源码安装运行**一个二进制**（`loop-server`），跑在 **Node.js 24** 上（插件宿主用它），使用**一个数据目录**（默认 `~/.loop_now`），不需要另装数据库或缓存。构建需要：

| 依赖 | 仓库基线版本 |
| --- | --- |
| Go | 1.27 或更高 |
| Node.js / npm | **24.21.0 / 11.19.0**；Web 脚本会校验这两个精确版本 |
| Agent CLI | Claude Code、Codex、Pi（1.5.1 及以上）、Antigravity、Grok 至少一个，自己装好并登录 |
| 其他 | Git |

激活符合要求的 Node 与 npm 后：

```sh
# 比如 Pi，用它自己的安装脚本装好，再登录一个模型提供方
curl -fsSL https://pi.dev/install.sh | sh
pi auth login <provider>

git clone --depth 1 --branch main https://github.com/AI-for-anyone/loop-now.git
cd loop-now
```

### 2. 配置服务端 {#configure-the-server}

在仓库根目录执行以下命令：

```sh
export LOOP_NOW_NODE_BIN="$(command -v node)"
```

::: danger 明文凭证
服务端把数据库和每日备份放在数据目录里，默认是服务端用户的 `~/.loop_now`（用 `LOOP_NOW_DATA_DIR` 修改），首次启动时自动建库。凭证以明文保存在这个数据库中，请保护好数据目录与备份。服务端读取进程环境变量，不会自动加载 `.env` 文件。
:::

选择一个**家目录之外**的持久工作目录，且其祖先目录中没有 `AGENTS.md` 或 `CLAUDE.md`，避免 Agent 继承无关的主机指令。全新安装的默认值是 macOS 的 `/Users/Shared/loop-now` 或 Linux 的 `/var/lib/loop-now`：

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

### 3. 构建并启动后端

一起构建服务端和配套版本的 `loopctl`：

```sh
mkdir -p bin
go build -o bin/loop-server ./cmd/loop-server
loop_version="$(bin/loop-server version)"
go run ./cmd/loopctl-dist -version "$loop_version" -out "$PWD/.local-build/loopctl-dist"

export LOOP_NOW_LOOPCTL_DIST_DIR="$PWD/.local-build/loopctl-dist"
bin/loop-server
```

启动时会检查依赖、应用待执行的数据库迁移，并创建默认组织与项目。API 监听 `127.0.0.1:8780`。一个数据目录同时只能由一个服务端使用；升级时保留数据目录和工作目录。

插件需要 Node 插件宿主（在 `plugins/` 下构建，Node 24.21.0）。只有设置了 `LOOP_NOW_PLUGIN_HOST_ENTRY` 服务端才会运行宿主；设置 `LOOP_NOW_PLUGIN_OFFICIAL_DIR` 后官方插件会作为 `builtin` 安装来源提供：

```sh
(cd plugins && npm ci --ignore-scripts && npm run build)
export LOOP_NOW_PLUGIN_HOST_ENTRY="$PWD/plugins/host/dist/main.js"
export LOOP_NOW_PLUGIN_OFFICIAL_DIR="$PWD/plugins/official"
```

Agent 画图用一个小的 Node 程序（在 `drawing-helper/` 下构建）。设置了 `LOOP_NOW_DRAWING_HELPER` 服务端才会运行它：

```sh
(cd drawing-helper && npm ci --ignore-scripts && npm run build -- --with-fonts)
export LOOP_NOW_DRAWING_HELPER="$PWD/drawing-helper/dist/main.js"
```

请在启动 `bin/loop-server` 之前设置好这些变量。`dist/main.js` 是自包含的单文件，可以复制到其他位置。可选的工具集成可能需要各自的依赖与凭证。

#### 从基于 PostgreSQL 的版本迁移 {#moving-from-a-postgresql-based-release}

SQLite 版之前的版本（到 v0.1.0 为止）把数据存在 PostgreSQL 和 Redis 里。把一套安装迁移过来：

1. 导入要求旧库处在 PostgreSQL 版的最后一个迁移，v0.1.0 还没有到。先检出 tag `pg-final`（PostgreSQL 版的最后一个提交），构建后用原来的配置启动一次，让它完成迁移，然后停掉。
2. 让 `LOOP_NOW_DATA_DIR` 指向一个还没有库的数据目录，把 `LOOP_NOW_DATABASE_URL` 设为旧库，运行一次 `loop-server import-postgres`。它在一个一致的快照里复制全部数据，核对行数与完整性，并打印每张表的行数；任何一步失败都不留下新库，也从不改动旧库。
3. 保持原来的 `LOOP_NOW_WORK_ROOT`，在这个数据目录上启动新的服务端。Redis 不再需要。

### 4. 启动控制台

在第二个终端中，仓库根目录，激活 Node 24.21.0 与 npm 11.19.0：

```sh
cd web
export LOOP_NOW_WEB_NODE_BIN="$(dirname "$(command -v node)")"
./bin/npm24 ci
./bin/npm24 run dev
```

打开 **[http://localhost:5173](http://localhost:5173)**。默认 API 地址已经配置好；如需修改，参见 [`web/.env.example`](https://github.com/AI-for-anyone/loop-now/blob/main/web/.env.example)。

## 给第一个 Agent 派活 {#give-your-first-agent-a-job}

控制台第一次打开、还没有 Agent 时，会自己打开 **开始用**（没走完之前，账号菜单里一直有它）：先确认有一个 AI 编程工具（CLI）能用，没有的话给出安装和登录的命令；然后给你一句话，“帮我建第一个项目，跑一个 hello world”（按 Tab 填入）。发出去会建一个全局 Agent「向导」，它建一个项目、给项目请一个 Manager，再让 Manager 跑一个 hello world 任务；每一步都先请你批准，任务写出的网页会在控制台里打开。想自己动手的话：

1. 看一下 **全局设置 › AI 编程工具**：这里列出 Loop Now 找到的 CLI，以及其它 CLI 怎么安装、怎么登录。
2. 创建 Agent，选好谁来跑和用哪个模型，并添加指令或 Skills。
3. 添加它需要的仓库或文件。启用插件并显式授予工具权限。
4. 开始对话。如需发送图片，选择支持图片输入的模型。
5. 想要协作时，添加专业 Agent 并指定项目的 Manager。

先用一个 Agent 和一个小任务起步，再扩展更长的流程。接下来可以阅读[核心概念](/zh/guide/concepts)，了解组织、项目、Agent、Inbox 和任务如何配合。

想照着做一遍，有两个例子：[Claude Code 写完让 Codex 审](/zh/guide/claude-code-codex-review)，[两个 Agent 并行改一个仓库](/zh/guide/parallel-agents-git-worktree)。
