<p align="center"><img src="web/public/favicon.svg" width="96" alt="Loop Now"></p>

<p align="center"><strong>你的编程 Agent，一个工作台。Claude Code、Codex、Antigravity、Grok 和 Pi 一起干活——跑在你自己的电脑上，手机也能接着用。</strong></p>

<p align="center"><img src="docs/readme/hero.zh-CN.png" width="100%" alt="Loop Now 控制台：Claude Code 上的 Agent 写修复计划，回复里有文件卡片、代码补丁、工具行和运行记录"></p>

<p align="center">
  <a href="https://github.com/AI-for-anyone/loop-now/releases/latest"><img src="https://img.shields.io/github/v/release/AI-for-anyone/loop-now?label=release" alt="最新版本"></a>
  <a href="https://github.com/AI-for-anyone/loop-now/stargazers"><img src="https://img.shields.io/github/stars/AI-for-anyone/loop-now?style=flat" alt="GitHub stars"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MITNC--1.0-blue" alt="MITNC-1.0"></a>
  <img src="https://img.shields.io/badge/desktop-macOS%20Apple%20silicon-black" alt="桌面版：macOS Apple 芯片">
  <img src="https://img.shields.io/badge/server-macOS%20%7C%20Linux-555" alt="服务端：macOS 和 Linux">
</p>

<p align="center">
  <a href="https://loop-now.app/zh/">官网</a> ·
  <a href="#快速开始">安装</a> ·
  <a href="#让-agent-帮你装">让 Agent 帮你装</a> ·
  <a href="#能拿它做什么">用法</a> ·
  <a href="#为什么用-loop-now">为什么用它</a> ·
  <a href="#文档">文档</a> ·
  <a href="https://github.com/AI-for-anyone/loop-now/issues">Issues</a>
</p>

<div align="center">

[English](README.md) · **简体中文**

</div>

<a id="快速开始"></a><a id="quick-start"></a>

# Loop Now

Loop Now 是一个跑在本机、源码公开的工作台，让你的编程 Agent 组成一个团队一起干活。每个 Agent 有自己的文件夹、对话和工具；
Manager 把活拆成任务，一步一步做，也可以几步同时做，中间的审查和返工你都看得见。Agent 用你已经在用的 CLI（Claude Code、
Codex、Pi 等）、用你自己的登录来跑。东西都留在你的电脑上，手机也能接着用。

- 🤝 **用你已经付过钱的 Agent。** Claude Code、Codex、Pi、Antigravity、Grok、任何 ACP 命令。
- 🧭 **看得见的任务。** Manager 写好流程，每一步都在自己的 git worktree 里做，最后提 PR。
- 📱 **在哪都能用。** 手机扫码配对，你的电脑会有自己的地址 `https://<编号>.loop-now.app`。
- 🧩 **能扩展。** 插件接进平台本身：事件、审批、账号、通知，打成一个有版本的包。

### 下载桌面版

适用于 Apple 芯片的 Mac。一个 DMG 里装着服务端和控制台；想用哪些 Agent CLI（Claude Code、Codex、Pi……），就像平时在终端里用
那样自己装上。

**[下载最新版 Loop Now for Mac →](https://github.com/AI-for-anyone/loop-now/releases/latest)**（`loop-now-desktop-<版本>-mac-arm64.dmg`）

应用经过苹果签名和公证，下载后像别的 Mac 应用一样双击打开。（v0.3.9 及更早的版本没有公证，第一次打开时要去
**系统设置 › 隐私与安全性**，点 **仍要打开**。）

<a id="让-agent-帮你装"></a>

### 让 Agent 帮你装

已经在用 Claude Code、Codex 或别的编程 Agent？把下面这段话发给它，让它来装：

```text
阅读 https://github.com/AI-for-anyone/loop-now/blob/main/docs/install.md ，
按里面的说明在这台电脑上安装 Loop Now。
替换任何东西、或者要用 sudo 之前先问我；
macOS 弹出提示时，告诉我该点哪里。
```

它会按你的电脑选桌面版还是服务端发行包，用 `SHA256SUMS` 核对下载的文件，启动起来，再告诉你控制台的地址。
[docs/install.md](docs/install.md) 是写给 Agent 看的，你也可以自己看。

### 运行服务端发行包（macOS 或 Linux）

```sh
# PLATFORM 填 darwin-arm64、darwin-amd64、linux-amd64 或 linux-arm64
V=0.10.1; PLATFORM=linux-amd64
BASE=https://github.com/AI-for-anyone/loop-now/releases/download
curl -fLO "$BASE/v$V/loop-now-$V-$PLATFORM.tar.gz"
tar -xzf loop-now-$V-$PLATFORM.tar.gz && cd loop-now-$V-$PLATFORM
LOOP_NOW_WORK_ROOT=/var/lib/loop-now ./loop-server
# 然后打开 http://127.0.0.1:8780/
```

发行包自带 Node，机器上要有 Git 和你想用的 Agent CLI。详细说明见 [安装和技术文档](#文档)。

<a id="手机-app"></a><a id="phone-app"></a>

### 手机 App

**安卓：[下载 App（APK）→](https://github.com/AI-for-anyone/loop-now/releases/latest/download/LoopNow-android.apk)**
（`LoopNow-android.apk`，这个链接永远指向最新版）

1. 在手机上打开 APK 并安装。安卓会先问一次是否允许浏览器或文件管理器安装应用。
2. 用邮箱登录（也可以用 Google、GitHub），和电脑上用同一个 Loop Now 账号。
3. 在电脑上打开 **全局设置 › 远程访问 › 允许从手机访问**。App 会列出你的电脑，点一台在线的就进入它的控制台。

手机上装过之前测试版 App 的，要先卸载一次：安卓不允许用不同钥匙签名的安装包覆盖安装（提示“未安装应用”）。

**iPhone：** App 还在路上。在那之前可以用手机浏览器：扫配对二维码，或者在
[loop-now.app/computers](https://loop-now.app/computers) 登录。

<a id="能拿它做什么"></a>

## 🎬 能拿它做什么

下面都是用一个示例项目真实录下来的。在控制台里跟你的 Manager——或者任何一个 Agent——这么说就行。

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/readme/scenes/01-task-fork-join.gif" width="100%" alt="Manager 把一句话变成任务：后端和网页并行，合并、审查后合入">
<p><strong>一句话变成一个任务。</strong><br><em>“加一个‘置顶笔记’功能。后端和网页同时做，然后审查，再提 PR。”</em><br>两个分支在各自的 worktree 里同时做，在汇合那一步合到一起，经过审查和一次返工，最后合入。</p>
</td>
<td width="50%" valign="top">
<img src="docs/readme/scenes/02-background.gif" width="100%" alt="测试在后台运行，结束后 Agent 跟进失败原因">
<p><strong>长活放到后台。</strong><br><em>“在后台把测试跑一遍，告诉我哪些挂了。”</em><br>测试还在跑，这一轮回复就先结束了；跑完后 Agent 自己回来报结果。</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/readme/scenes/03-file-card.gif" width="100%" alt="Agent 做了动画网页，点文件卡片在沙箱标签页打开">
<p><strong>做出来的文件，点开就能看。</strong><br><em>“给我做一个鹈鹕骑自行车的动画网页。”</em><br>Agent 写的文件显示成卡片，点一下就在一个隔离的新页面里打开。</p>
</td>
<td width="50%" valign="top">
<img src="docs/readme/scenes/04-phone.gif" width="100%" alt="配对手机，在手机上聊天并批准请求">
<p><strong>手机几秒钟配好。</strong><br>扫一下二维码，就能在手机上聊天、看任务进度、批准 Agent 的操作。</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/readme/scenes/05-switch-runtime.gif" width="100%" alt="对话中途把 Agent 从 Claude Code 换到 Codex，之前的对话一起带过去">
<p><strong>换一个来干。</strong><br>聊到一半，把对话从 Claude Code 换到 Codex，前面说过的都会带过去。在 Claude Code 或 Codex 里聊过的对话，也能导入进来接着聊。</p>
</td>
<td width="50%" valign="top">
<img src="docs/readme/overview.png" width="100%" alt="Loop Now 概览：每个 Agent 的运行状态、待批准的请求、后台任务和今天的 token 用量">
<p><strong>大家在干什么，一眼看清。</strong><br>谁在干活、谁在等你、后台在跑什么，还有今天用了多少 token。</p>
</td>
</tr>
</table>

<a id="为什么用-loop-now"></a>

## ✨ 为什么用 Loop Now

### 1. 用你自己的 Agent

一个 Agent 可以跑在下面任何一个上，每条消息都能换，对话会跟着过去：

<p><img src="docs/readme/runtimes-logos.png" width="640" alt="可以跑在 Claude Code、Codex、Antigravity、Grok 和 Pi 上"></p>

| 跑在哪 | 怎么跑 |
| --- | --- |
| **Claude Code、Codex、Pi** | 用你电脑上装好的 CLI，用你自己的登录、订阅和配置（Pi 的提供方和模型就是你的 Pi 里有的那些）。Loop Now 不读、也不存你的登录信息。 |
| **Antigravity、Grok、任何 ACP 命令** | 通过 Agent Client Protocol，用这个 CLI 自己的登录。 |

<p align="center"><img src="docs/readme/runtimes.png" width="100%" alt="输入框里的运行方选择，刚从 Claude Code 交接给 Codex"></p>

- **用你自己的配置，或者一份干净的。** 打开 **用我本机的 CLI 配置**，跑在 CLI 上的 Agent 会加载你的设置、`CLAUDE.md`、插件、
  Skills 和 MCP 服务，跟你在终端里一样；关着时，它只拿到 Loop Now 给的东西。
- **权限模式。** *逐项批准*、*改文件不用问*、*自动审查*、*完全放开*。要你批准的操作会以卡片出现在对话里，哪台设备上都能点。
- **用你自己的 Chrome。** 打开“可以使用 Chrome”后，各种 CLI 的 Agent 都能通过 Loop Now 的扩展（它会自己找到桌面版）在你的
  Chrome 里开网页、读页面、点击、输入，标签都放在一个“Loop Now”组里，每个动手的步骤先问你（[说明](docs/zh/guide/browser.md)）。
- **后台的活看得见。** Agent 在后台开的长命令和子 Agent 都列出来，能停掉；跑完后 Agent 会接着说。
- **AI 帮写。** 用你选的 CLI 帮你起草 Agent 的 Prompt。

### 2. 看得见的任务，配上真正的 git 流程

Manager Agent 把一个请求变成一个**任务**：由若干步骤组成的流程，每一步由一个 Agent 做，往下走有带名字的路（“验证通过”“要改”），
返工的次数有上限。任务一开始流程就定死了，按你认可的样子跑。

| | |
| --- | --- |
| **一个任务一个 worktree** | git 仓库里的任务有自己的 worktree 和分支；别的文件夹会复制一份、只读，结果存成产物。收尾时只在不会丢东西的情况下才删 worktree。 |
| **并行步骤** | 流程可以分叉成几个分支同时跑，每个分支在自己的 worktree 里；汇合那一步把它们合起来，有冲突就在那一步解决。 |
| **干净的步骤** | 每一步都从一段干净的对话开始，带着专门为这一步写的 Prompt，不用每次都重读一大段聊天记录。 |
| **一个任务一个 PR** | 每一步都提交、推送到任务分支；最后一步可以提 PR、等 CI、合并——Manager 在流程里怎么写就怎么做。 |
| **全程有记录** | 每一步的对话、工具调用、耗时、token 用量、提问和产物都跟着任务留下来。 |

<p align="center"><img src="docs/readme/task.png" width="100%" alt="Loop Now 任务：两个分支在各自的 worktree 里并行，在汇合步骤合并，再经过审查和修复循环"></p>

### 3. 在哪都能用，手机也行

打开 **全局设置 › 远程访问 › 从手机访问**，登录一个 Loop Now 账号，你的电脑就会通过 Cloudflare 通道拿到一个公网地址
`https://<编号>.loop-now.app`。手机扫一下配对二维码就进来了：聊天、批准操作、看任务进度，都是实时的。安卓手机还可以装
[手机 App](#手机-app)：它列出你的电脑，有审批、提问或任务完成时会通知你。

- 只有配对过的设备能进；每台设备都能随时移除，30 天没用的要重新配对。
- 控制台和你的对话走的是 手机 → Cloudflare → 你的电脑。`relay.loop-now.app` 这个中转服务负责账号、通道和地址，
  看不到控制台的流量，也拿不到设备的登录。
- 你的电脑要一直开着 Loop Now。在这台电脑上打开控制台不用登录。

<p align="center"><img src="docs/readme/phone.png" width="100%" alt="用二维码配对手机，然后在手机上批准 Agent 的请求"></p>

### 4. 能扩展：插件

一个插件就是一个文件夹，`package.json` 就是它的清单。它跑在服务端旁边的一个 Node 插件宿主里，扩展的是平台本身：

- **订阅事件**：一轮回复结束、来了一条消息、任务往下走了一步；
- **插一手**：拦下、修改或接管正在发生的事（比如控制台里的一条命令），或者只是旁观；
- **存状态和密钥**，设置表单按插件的 JSON Schema 自动生成；
- **带来账号和渠道**：比如接入一个外部身份、发送通知；
- **调用平台 API**，用的令牌只有你批准过的权限。

装一次，按项目启用。官方插件里有一个 webhook，把收件箱的事件 POST 到你的地址。给 Agent 用的工具来自 Skills 库和各个 CLI
自己的配置，不来自插件。
看 [插件指南](https://loop-now.app/zh/plugins/) 和 [插件规范](plugins/SPEC.md)。

<a id="文档"></a>

## 🛠 安装和技术文档

完整文档：**[loop-now.app/zh](https://loop-now.app/zh/)**——
[快速开始](https://loop-now.app/zh/guide/getting-started)、
[核心概念](https://loop-now.app/zh/guide/concepts)、
[架构](https://loop-now.app/zh/guide/architecture)、
[配置](https://loop-now.app/zh/reference/configuration)。

### 桌面版

- **安装：** 打开 DMG，把 Loop Now 拖进“应用程序”，双击打开。应用经过苹果签名和公证（v0.3.9 及更早的版本第一次打开要去
  **系统设置 › 隐私与安全性 › 仍要打开**）。
- **运行：** 菜单栏里有一个 Loop Now 图标。关掉窗口，服务端和 Agent 照样在后台跑；从菜单里选 **退出** 才会全部停掉。
- **命令行：** 从菜单栏图标 › **安装命令行工具…** 或 **全局设置 › 命令行工具** 安装 `loopctl`（要输一次电脑密码）。
  外部身份通过一个只在本机的 TLS 端口连进来：菜单栏图标 › **外部身份连接方式…**。
- **数据：** 数据库和每天的备份在 `~/Library/Application Support/Loop Now/default/data`，Agent 的文件夹在
  `/Users/Shared/loop-now-desktop/default`，日志在 `~/Library/Logs/Loop Now/default`。
- **更新：** v0.3.9 之后的版本会自己更新。有新版本时，菜单栏图标和控制台侧边栏会提示，并给出 **下载并更新**；你点了才下载。
  侧边栏会显示下载进度，下好后提示“新版本 X 已下载，重启后更新”。你点 **重启并更新**（有 Agent 或任务步骤在干活时，会先说重启
  会打断几个）或下次退出时才安装；Loop Now 绝不自己重启。想让新版本一出来就在后台自动下载，就打开 **自动下载并安装更新**（菜单栏
  图标，或 **全局设置 › 应用更新**；默认关）。新版本改数据库之前，会先把数据库复制一份放在每天的备份旁边，旧版本能打开这份副本。
  v0.3.9 及更早：退出，用新 DMG 里的应用替换掉旧的，再打开；数据都在。

### 服务端发行包（macOS、Linux）

每个版本都有 `loop-now-<版本>-<平台>.tar.gz`，平台有 `darwin-arm64`、`darwin-amd64`、`linux-amd64`、`linux-arm64`。
包里有 `loop-server`（内置控制台）、`loopctl`、插件宿主、官方插件和 Node 24.21。

```sh
# 核对下载的文件（Linux：sha256sum -c --ignore-missing SHA256SUMS）
shasum -a 256 -c --ignore-missing SHA256SUMS
# 用 tar 解压；在 macOS 上用访达解压会被隔离
tar -xzf loop-now-<版本>-<平台>.tar.gz
export LOOP_NOW_DATA_DIR="$HOME/.loop_now"
export LOOP_NOW_WORK_ROOT=/var/lib/loop-now   # macOS：/Users/Shared/loop-now
./loop-server                                 # 控制台在 http://127.0.0.1:8780/
```

工作根目录要放在主目录之外，上层不能有 `AGENTS.md` 或 `CLAUDE.md`，免得 Agent 继承不相干的说明。登录凭据以明文存在数据目录里，
请保护好它和它的备份。

### Docker Compose

```sh
docker compose up --build -d      # 控制台在 http://localhost:5173
```

端口只发布在 `127.0.0.1` 上。`loopdata` 卷里有数据库、Agent 文件夹和会话；`docker compose down -v` 会把它删掉。
容器看不到宿主机的文件夹，也不共享宿主机上 CLI 的登录，除非你自己挂载进去。

### 从源码运行

需要 Go 1.27+、Node.js 24.21.0 / npm 11.19.0、Git，以及你想用的 Agent CLI。先构建服务端和配套的 `loopctl`，再起控制台：

```sh
git clone --depth 1 https://github.com/AI-for-anyone/loop-now.git && cd loop-now
go build -o bin/loop-server ./cmd/loop-server
go run ./cmd/loopctl-dist -version "$(bin/loop-server version)" \
  -out "$PWD/.local-build/loopctl-dist"
LOOP_NOW_LOOPCTL_DIST_DIR="$PWD/.local-build/loopctl-dist" bin/loop-server
# 另开一个终端；控制台在 http://localhost:5173
cd web && ./bin/npm24 ci && ./bin/npm24 run dev
```

工作根目录、Agent CLI 和所有环境变量，见 [快速开始](https://loop-now.app/zh/guide/getting-started)。

### 整体结构

```mermaid
flowchart LR
    Phone[手机 / 其它设备] -->|Cloudflare 通道| Server
    UI[网页控制台 / 桌面版] <-->|HTTP 和 SSE| Server[Go 服务端]
    Server <--> DB[(SQLite)]
    Server -->|RPC / stdio| Runtimes[Pi · Claude Code · Codex · ACP CLI]
    Server <-->|stdio| Host[Node 插件宿主]
    Server -.->|登录、通道| Relay[relay.loop-now.app]
```

| 目录 | 内容 |
| --- | --- |
| [`internal/server/`](internal/server/) | Go API、调度、任务、存储，以及各种 Agent 运行方式 |
| [`web/`](web/) | React、TypeScript 和 Vite 写的控制台 |
| [`desktop/`](desktop/) | Electron 桌面版 |
| [`cmd/loopctl/`](cmd/loopctl/) | 给 Agent 和外部身份用的 JSON 命令行 |
| [`plugins/`](plugins/) | 插件规范、宿主、SDK 和官方插件 |
| [`api/`](api/) | 控制台和 Agent 用的 OpenAPI 接口约定 |

### 使用边界

Loop Now 现在是早期的个人版：一个人，一台电脑。

- 在这台电脑上打开控制台不用登录；请只在本机访问。别的设备只能通过“远程访问”、以配对过的设备身份进来。
- Agent 以你的系统用户身份在本机执行命令。任务文件夹不是安全沙箱；请选你信得过的权限模式和插件。
- 模型和工具服务商仍然会收到你发给它们的内容。
- 重启或更新会打断正在进行的回复；点 **重启并更新** 时会先说会打断几个。

## 🤝 参与贡献

欢迎提 Issue 和 PR。先读 [AGENTS.md](AGENTS.zh-CN.md) 里的工作约定（英文优先、接口以 `api/*.yaml` 为准、改动说明写在 PR 描述里），
以及 [贡献指南](https://loop-now.app/reference/contributing)。
Loop Now 是用 Loop Now 开发的：大多数改动由它自己的 Agent 规划、实现、验证并合并。

### 许可证

Loop Now 使用 [MITNC-1.0](LICENSE)（MIT + NO CLAUDE）许可证。自带的第三方组件（例如 Node.js）沿用它们各自的许可证。

## Star History

<a href="https://www.star-history.com/#AI-for-anyone/loop-now&Date">
  <img src="https://api.star-history.com/svg?repos=AI-for-anyone/loop-now&type=Date" width="600" alt="Loop Now 的 Star 历史">
</a>
