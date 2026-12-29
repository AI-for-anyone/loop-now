---
title: Loop Now 服务端环境变量和默认值
titleTemplate: false
description: 查找监听地址、数据目录、插件路径、并发进程数量和空闲超时等配置项的用途与默认值。
---

# 配置项

服务端的全部选项与默认值定义在 [`internal/server/config/config.go`](https://github.com/AI-for-anyone/loop-now/blob/main/internal/server/config/config.go)。服务端读取进程环境变量，不会自动加载 `.env` 文件。

## 常用配置

| 变量 | 用途 / 默认值 |
| --- | --- |
| `LOOP_NOW_LISTEN_ADDR` | 控制台 API；`127.0.0.1:8780` |
| `LOOP_NOW_DATA_DIR` | 数据库（`db/`）与每日备份（`backups/`）；默认为服务端用户的 `~/.loop_now` |
| `LOOP_NOW_WORK_ROOT` | 持久的 Agent 工作区与运行文件；和数据目录一样，同时只给一个服务端实例（由 `.loop-now-server.lock` 锁定） |
| `LOOP_NOW_CONTEXT_DIR` | 共享的项目（`projects/<id>/`）与全局（`global/`）上下文文件夹；默认为服务端用户的 `~/.loop_now` |
| `LOOP_NOW_PLUGIN_HOST_ENTRY` | 插件宿主入口的绝对路径，由 Node 运行；不设置则插件的平台侧不运行 |
| `LOOP_NOW_DRAWING_HELPER` | 替 Agent 画图的程序的入口文件的绝对路径，需要时由 Node 运行；不设置则 Agent 不能画图。编辑器的字体取自服务端提供的控制台，或入口文件旁边的 `fonts/` 文件夹 |
| `LOOP_NOW_PLUGIN_OFFICIAL_DIR` | 随平台发布的官方插件目录（每个插件一个目录）；不设置则没有 `builtin` 安装来源 |
| `LOOP_NOW_PLUGIN_MARKET_URL` | 官方插件市场 `loop-now-market.json` 的 `https` 地址；默认为官方市场索引，可指向其他地址 |
| `LOOP_NOW_PI_MAX_PROCESSES` | `0` 表示不限；正数限制 Agent 运行时进程的数量（所有 CLI，名字是历史沿用） |
| `LOOP_NOW_PI_IDLE_TIMEOUT` | Agent 运行时进程（所有 CLI）空闲回收超时；`10m` |
| `LOOP_NOW_CONSOLE_ORIGINS` | 允许跨源调用 API 的浏览器来源（Vite 开发服务器）；默认本地 5173 端口，`none` 表示一个都不允许。服务端自己提供的控制台是同源，不需要列出 |
| `LOOP_NOW_TEXT_EDIT_MAX` | 控制台在 Agent 文件夹和上下文文件夹里能预览（包括图片）或在线编辑的最大文件；默认 `20MiB`。不能大于 `LOOP_NOW_MAX_FOLDER_UPLOAD`（默认 `1GiB`，写入这些文件夹的单个文件上限） |
| `LOOP_NOW_LARK_USER_BUNDLE_DIR` | 可选的已验证飞书用户 CLI 包 |
| `LOOP_NOW_RELAY_URL` | 账号和通道用的 Loop Now 中继（见[远程访问](#remote-access)）；默认 `https://relay.loop-now.app`。只有本机回环地址可以用 `http`，用于本地开发的中继 |
| `LOOP_NOW_CLOUDFLARED_PATH` | 通道要运行的 `cloudflared` 的绝对路径；设置后只用它。不设置时先在 `PATH` 上找，再下载固定版本 |
| `LOOP_NOW_TERMINAL` | `on` 在启动时打开[终端](#terminal)，用于不由桌面应用运行的服务端（那里只能这样打开）；桌面应用运行服务端时忽略它。默认关闭 |

## 数据目录与备份

数据库是 SQLite：`data.db` 保存平台状态与凭证（明文），`events.db` 保存运行与审计日志。一个数据目录同时只能由一个服务端使用。服务端每天做一次检查点、清理 90 天前的运行与审计日志，并写一份备份。

| 变量 | 用途 / 默认值 |
| --- | --- |
| `LOOP_NOW_DATA_DIR` | 数据目录；默认为服务端用户的 `~/.loop_now` |
| `LOOP_NOW_BACKUP_DIR` | 每日备份的目录，每份一个以时刻命名的子目录；默认 `<数据目录>/backups` |
| `LOOP_NOW_BACKUP_KEEP` | 保留几份每日备份；默认 `2` |

`loop-server backup <目录>` 随时写一份备份，服务运行中也可以。`loop-server import-postgres` 用于一次性从基于 PostgreSQL 的版本迁移（见[快速上手](/zh/guide/getting-started#moving-from-a-postgresql-based-release)）。

## 源码安装必需

| 变量 | 用途 |
| --- | --- |
| `LOOP_NOW_NODE_BIN` | 用于运行插件宿主的 Node 二进制路径 |
| `LOOP_NOW_LOOPCTL_DIST_DIR` | 存放配套版本 `loopctl` 发行包的目录（发行包里默认取 `loop-server` 旁边的） |
| `LOOP_NOW_BROWSER_EXTENSION_DIR` | 构建好的 Chrome 扩展（`extension/dist`）；发行包里默认取 `loop-server` 旁边的 `browser-extension/`。没有的话，设置 › 浏览器 里没有开发用的副本（Chrome 应用商店装的扩展照样能连） |

## 发行包与桌面壳

发行包（`scripts/release/build.sh` 或 `release` 工作流产出）解开是一个目录：

| 路径 | 内容 |
| --- | --- |
| `loop-server` | 内嵌控制台的服务端，在自己的端口上于 `/` 提供控制台 |
| `loopctl-dist/` | 各平台的 `loopctl` |
| `plugins/host/main.js`、`plugins/official/` | 插件宿主与官方插件 |
| `drawing-helper/` | 替 Agent 画图、把图做成图片的程序，附带其中各部分的许可证（`THIRD-PARTY-LICENSES.txt`） |
| `loop-now-browser-host` | Chrome 的 native messaging 帮手程序，告诉 Loop Now 的扩展这个服务端在哪；服务端登记它时把它复制到 `<数据目录>/browser-host`（见 [Agent 用你的 Chrome](../guide/browser.md)） |
| `browser-extension/` | Loop Now 的 Chrome 扩展，开发用：服务端在 `<数据目录>/browser-extension` 里放一份，用“加载已解压的扩展程序”加载 |
| `runtime/node/` | Node 24.21.0（带 npm），给插件宿主和画图程序用 |

`LOOP_NOW_NODE_BIN`、`LOOP_NOW_LOOPCTL_DIST_DIR`、`LOOP_NOW_PLUGIN_HOST_ENTRY`、`LOOP_NOW_PLUGIN_OFFICIAL_DIR`、`LOOP_NOW_DRAWING_HELPER` 没有设置、而 `loop-server` 旁边有对应文件时就用它们，机器上不必另装 Node。发行包不带任何 Agent CLI：Claude Code、Codex、Pi、Antigravity、Grok 由使用者自己安装，服务端到登录 shell 的 `PATH` 上找；Agent 也用这个 `PATH` 跑，和使用者的终端一样（随包的 Node 不放进去）。

| 变量 | 用途 |
| --- | --- |
| `LOOP_NOW_WEB_DIR` | 从这个目录提供控制台，代替内嵌的 |
| `LOOP_NOW_READY_FILE` | 开始提供服务后把 `{"url","pid","version"}` 写到这个文件（退出时删除）；配合 `LOOP_NOW_LISTEN_ADDR=127.0.0.1:0` 得知端口。就绪检查：`GET <url>/healthz` |
| `LOOP_NOW_BROWSER_NATIVE_HOST` | 登记 native messaging 帮手程序，让 Chrome 应用商店装的扩展找到这个服务端：`on` 每次启动都登记给当前用户的 Chrome（装了的话也有 Chromium、Edge、Brave；Windows 上写在 `HKEY_CURRENT_USER`），桌面版就是这样；`off` 从不登记；用 `PATH` 那样的分隔符隔开的绝对路径 `NativeMessagingHosts` 文件夹，只登记在这些地方（比如测试用 Chrome 资料的 `<user-data-dir>/NativeMessagingHosts`）。不设：只在运行过 `loop-server browser-host install` 之后登记 |
| `LOOP_NOW_BROWSER_HOST_BIN` | 要登记的帮手程序；默认是 `loop-server` 旁边的 `loop-now-browser-host` |

`loop-server` 的退出码：`0` 正常退出，`1` 其他启动失败或退出过程出错，`2` 配置有误，`3` 数据目录或工作根正被另一个实例使用，`4` 监听地址已被占用。

<a id="phones-and-other-devices"></a>

## 远程访问 {#remote-access}

**全局设置 › 远程访问**让手机或另一台电脑在任何地方使用同一个控制台：这台电脑登录 Loop Now 账号，拿到一个地址 `https://<编号>.loop-now.app`，并保持一条 Cloudflare 通道连到第二个监听，即“供其它设备连接的端口”（接口里叫 remote door）。一个请求能做什么，由它从哪个监听进来决定，从不看请求头。

- **Loop Now 账号。** “登录”会在系统浏览器里打开 Loop Now 中继（`relay.loop-now.app`）的登录页；你在那里确认后，浏览器回到这台电脑一次，落在服务端为这次登录临时打开的本机端口上（PKCE、一次性代码）。中继发的凭证保存在 `<数据目录>/relay/host.json`，只有服务端的用户能读，不写进日志，也不显示。“退出登录”会让中继作废它并删除，同时关掉“允许从手机访问”；地址仍为这台电脑保留。
- **允许从手机访问（默认关闭）。** 打开（要先登录）会打开供其它设备连接的端口，在中继登记这台电脑一次（之后地址不再变），并运行 `cloudflared`：通道由这台电脑向外连出，不用设置路由器。服务端依次使用 `LOOP_NOW_CLOUDFLARED_PATH`、`PATH` 上 2026.10.3 及以上的 `cloudflared`，都没有时从 Cloudflare 的 GitHub 发布页下载固定版本到 `<数据目录>/tools/cloudflared` 并核对 SHA-256。`cloudflared` 退出或与 Cloudflare 断开两分钟时，服务端会重新开通道并重启它，接连很快失败时等得越来越久；开关开着时服务端启动也会这样做。关闭会停掉 `cloudflared`。“释放地址”会在中继删除通道和地址，之后再打开会拿到新地址。这台电脑要一直开着（关掉桌面应用的窗口它仍在运行，退出应用就停了）。
- **供其它设备连接的端口。** 在 `127.0.0.1` 上监听，端口由服务端选定并在重启后保持不变，也可以自己指定（`GET` / `PUT /api/v1/remote-access`）；通道转发到这里。关闭时会断开上面的所有连接，并关掉“允许从手机访问”。
- **配对。** “添加设备”生成一个只能用一次、10 分钟内有效的配对码，显示成二维码和链接 `<地址>/pair#<配对码>`（通道在线时是通道地址，否则是这个端口自己的地址）；配对码放在链接的 `#` 之后，不会作为路径或查询参数发给服务端，也不会写进日志。只有这台电脑能生成配对码。一分钟内错 10 次后，配对要等一分钟。
- **这台电脑的名字。** 每台电脑都有名字，显示在账号的电脑列表里，以及账号下其它电脑的控制台里。默认用电脑自己的名字（macOS 上是“系统设置 › 通用 › 共享”里的电脑名称，其它系统是主机名），可以在同一页改；最多 64 个字，不能有控制字符、换行或改变文字方向的字符。登记时和每次改名都会告诉中继（`GET` / `PATCH /api/v1/computer`）。
- **用 Loop Now 账号打开。** `https://loop-now.app/computers` 列出登录了你账号的电脑，以及它们在不在线。在那里登录后，点一台在线的电脑就直接进入它的控制台，不用配对链接：中继确认这台电脑是你的、并且在线，再通过它的通道向它要一个一次性配对码（2 分钟内有效），然后把浏览器送到它的 `/pair#<配对码>`。这次调用用中继发给这台电脑的密钥签名（保存在 `<数据目录>/relay/host.json`，不写进日志）；签名不对、和这台电脑的时钟差超过 2 分钟、或者重复的调用都会被拒绝，“允许从手机访问”关着时也一律拒绝。在电脑自己的地址打开配对页，会看到**用 Loop Now 账号登录**，走的是同一条路。这样进来的设备和其它设备一样出现在设备列表里，也一样可以移除；没有账号时，二维码和链接配对照常可用。
- **切换电脑。** 这台电脑登录了账号、且账号下还有别的电脑时，控制台左下角的账号菜单里会列出它们（窗口窄的时候在顶部那条栏里），在线的带一个绿点；选一台就通过 `https://loop-now.app/open/<编号>` 打开它（在新标签页打开；桌面应用里用系统浏览器打开）。
- **安卓 App。** 每个版本的发布文件里都有安卓版的 Loop Now App：`LoopNow-android.apk`（[最新版](https://github.com/AI-for-anyone/loop-now/releases/latest/download/LoopNow-android.apk)）。在手机上打开它就能安装（安卓会先问一次是否允许浏览器或文件管理器安装应用）；以后新版本的 App 直接装在旧版上面，不用重新登录。登录你的 Loop Now 账号后，它列出你的电脑，点一台在线的就进入它的控制台，有审批、提问或任务完成时还能通知你。手机上装过之前的测试版 App（用另一把钥匙签名）的，要先卸载一次：安卓不允许用不同钥匙签名的安装包覆盖安装（提示“未安装应用”）。
- **登录状态。** 配对过的设备可以使用控制台的全部功能。登录状态保存在 Cookie 里（HttpOnly、SameSite=Strict，HTTPS 下加 Secure），服务端只保存它的哈希。30 天没用过的设备要重新配对；移除设备会立刻结束它的登录，并断开它正在接收的实时更新。
- **这个端口拒绝的请求。** 没有设备登录的 API 请求，配对除外（控制台本身的页面文件谁都能取，配对页才能打开）；生成配对码、设备列表和这个端口的设置，即使已经登录；`Origin` 不是这个端口自己的请求（它的本机地址，或中继给的 `https://<编号>.loop-now.app`；不看 `Host` 请求头；包括 `Origin: null`），以及没有 `Origin` 的修改（上面中继的签名调用除外）；`Authorization` 请求头里的令牌；Agent 接口和插件 hooks。这里也不提供选择路径的对话框，因为它会弹在这台电脑的屏幕上。
- 本机控制台监听，以及外部身份和 `loopctl` 用的外部 TLS 端口，都不变。

## 终端 {#terminal}

控制台里的**终端**在伪终端上运行这台电脑当前用户的 shell，和用 SSH 登录的终端一样：全屏程序、颜色、改窗口大小和 Ctrl-C 都能用。主要给远程用（手机或别的电脑通过远程访问进来），在电脑本机的控制台里也能用。从某个 Agent 的三个点里打开时，直接开在这个 Agent 的工作文件夹。

- **默认关闭。** 在**设置 › 终端**里打开，要你在这台电脑上确认：桌面应用（macOS）弹出系统自己的验证，按指纹或输开机密码，通过后才给页面一个只对这次改动有效、只能用一次的确认。不带确认的本机接口请求（Agent 的 shell 也能发）会被拒绝。不由桌面应用运行的服务端没法确认，只能在启动时用 `LOOP_NOW_TERMINAL=on` 打开。关闭不用确认，会结束所有终端。
- **谁能用。** 这台电脑上的控制台；通过这台电脑登录的 Loop Now 账号配对的设备（从手机 App 或 `loop-now.app/computers` 打开的）；用配对码配对的设备，要你在设备列表里逐台允许，同样要确认。这台电脑退出账号或换了账号，账号配对的设备立刻不能用；移除设备或收回它的权限，它的终端连接立刻断开。外部身份的令牌、插件和 Agent 永远用不了终端。
- **一律不能用的情况：** 服务端以 root 运行（比如 Docker 镜像）、控制台监听的不是本机回环地址（`LOOP_NOW_LISTEN_ADDR`），或者在 Windows 上。
- **终端是什么。** 你的登录 shell（`$SHELL`，没有时 macOS 用 zsh、Linux 用 bash），在你的主目录，以你的用户运行，环境变量从头建：服务端自己的变量一个都不带进去，其余由 shell 的配置文件补上。最多同时开 8 个。连接断了终端还在；从任何允许的设备再打开，会补上中间滚过去的内容（最近 1 MiB）然后接着用。shell 退出、你关掉它、终端被关闭、Loop Now 停止，或者 24 小时没人连着，终端就结束；结束时它会话里的进程都会结束，离开会话的程序（tmux 服务、`setsid`）和忽略挂断信号的程序（`nohup`）除外，和 SSH 一样。
- **使用记录。** 设置 › 终端里列出谁什么时候打开或关闭了终端、允许了哪些设备、谁打开、连上和关掉了哪个终端，保留 30 天。Loop Now 从不记录输入或显示的内容；shell 照常保存它自己的历史。

## 安全边界

当前版本面向**可信的个人使用**：

- 控制台没有身份验证。请保持本机回环访问，不要暴露到公共网络。别的设备通过上面的远程访问进来，需要先配对。
- Agent 以服务端的操作系统用户身份执行本地命令。任务目录相互独立，但不是操作系统级的安全沙箱。
- 插件会执行代码，只安装你信任的来源。模型与工具访问同样取决于你提供的凭证与权限。
- 对话历史是持久的，但服务端重启不保证执行不间断、也不自动重放在途工作。建议在 Agent 空闲时升级。
