import { app } from 'electron'
import type { ServerState } from './server'

// The shell's own UI text, Chinese or English depending on the system's preferred language. The console decides its own language.
const zhCN = {
  state: {
    stopped: '已停止',
    starting: '正在启动…',
    running: '运行中',
    degraded: '数据库不可用',
    restarting: '正在重启…',
    failed: '启动失败',
    crashed: '已停止：多次崩溃',
    stopping: '正在停止…',
  } satisfies Record<ServerState, string>,
  tray: {
    profile: (name: string) => `配置：${name}`,
    defaultProfile: '默认',
    // Directories specified by desktop.json, appended to the profile line.
    dirs: {
      workRoot: (path: string) => `工作根 ${path}`,
      dataDir: (path: string) => `数据目录 ${path}`,
      contextDir: (path: string) => `上下文目录 ${path}`,
    },
    open: '打开窗口',
    browser: '在默认浏览器打开',
    logs: '查看日志',
    cli: '安装命令行工具…',
    external: '外部身份连接方式…',
    update: (version: string) => `有新版本 ${version}，去下载…`,
    // A signed release downloads the new version by itself (see updates.ts), then offers to restart.
    // The switch is off (or a download failed): the version is offered, and downloads on "下载并更新" (Download and Update).
    offer: (version: string) => `有新版本 ${version}`,
    download: '下载并更新',
    downloading: (version: string) => `正在下载新版本 ${version}…`,
    downloaded: (version: string) => `新版本 ${version} 已下载，重启后更新`,
    install: '重启并更新',
    // A checkbox, saved in the shell's settings; usable only when this build can install updates.
    autoUpdate: '自动下载并安装更新',
    restart: '重启服务',
    quit: '退出 Loop Now',
  },
  cli: {
    moveFirst: '先把 Loop Now 移到"应用程序"文件夹',
    moveFirstDetail: '命令行工具链接到 app 里自带的 loopctl；app 留在下载目录或磁盘映像里时，这个链接会失效。',
    firstPromptTitle: '在终端安装 loopctl 命令行工具？',
    firstPromptDetail: (link: string) =>
      `loopctl 让你在终端里，或通过 Claude Code、Codex 等其他 AI 工具管理 Loop Now。\n\n点击“安装”会在 ${link} 建立指向 Loop Now 自带 loopctl 的链接（需要输入一次管理员密码）。以后随时可以从菜单栏或全局设置再装。`,
    firstPromptDetailWindows: (dir: string) =>
      `loopctl 让你在终端里，或通过 Claude Code、Codex 等其他 AI 工具管理 Loop Now。\n\n点击“安装”会把 ${dir} 加进你的用户 PATH（不需要管理员密码，新开的终端里即可使用）。以后随时可以从托盘图标或全局设置再装。`,
    later: '以后再说',
    confirm: '安装 loopctl 命令行工具？',
    confirmDetail: (link: string) => `会在 ${link} 建一个指向 Loop Now 自带 loopctl 的链接，需要输入管理员密码。`,
    replace: (link: string) => `${link} 已经存在`,
    replaceDetail: (points: string) => `它现在指向 ${points}。要换成 Loop Now 自带的 loopctl 吗？需要输入管理员密码。`,
    install: '安装',
    replaceButton: '替换',
    cancel: '取消',
    done: '已安装 loopctl',
    already: 'loopctl 已经安装',
    failed: '没能安装 loopctl',
    external: '下一步：在终端里，loopctl 以外部身份连接 Loop Now。先在控制台的“外部身份”里创建身份并签发令牌，再点菜单栏（托盘）的“外部身份连接方式…”获取配置命令。',
    // Windows: add the bundled bin directory to the user PATH.
    pathConfirm: '把 loopctl 加进 PATH？',
    pathConfirmDetail: (dir: string) => `会把 ${dir} 加进你的用户 PATH（不需要管理员）。新开的终端里就能用 loopctl；已经开着的终端要重开。`,
    pathAlready: 'loopctl 已经在 PATH 里',
    pathAlreadyDetail: (dir: string) => `${dir} 已在你的用户 PATH 里。`,
    pathDone: '已把 loopctl 加进 PATH',
    pathDoneDetail: (dir: string) => `已加入 ${dir}。新开的终端里可以直接用 loopctl；已经开着的终端要重开。`,
    // The PATH write reported success, but reading it back does not show the directory.
    pathMissing: (dir: string) => `PATH 写完后没有 ${dir}`,
    add: '加入',
  },
  // Tray "外部身份连接方式…" (External Identity Connection…): the external TLS port's address, the self-signed certificate and the command
  // that configures the token into loopctl.
  external: {
    title: '外部身份与 loopctl 的连接方式',
    detail: (url: string, caFile: string, command: string) =>
      `对外 TLS 端口（只在本机）：${url}\n证书（自签，loopctl 用 --ca-file 指定）：${caFile}\n\n在控制台的"外部身份"里创建身份并签发令牌（lne_ 开头），然后在终端运行下面的命令，把令牌粘贴进去并回车：\n\n${command}\n\n端口已记住，重启后地址不变。`,
    copy: '复制命令',
    close: '关闭',
  },
  quit: {
    message: '退出 Loop Now？',
    detail: '会停掉服务端和所有正在运行的 Agent。',
    // Appended to the detail when a new version is downloaded: Squirrel.Mac installs it as the app quits.
    update: (version: string) => `退出时会装好新版本 ${version}，下次打开就是新版本。`,
    confirm: '停止并退出',
    cancel: '取消',
  },
  // "重启并更新" (Restart and Update), from the menu bar or the console.
  update: {
    confirmTitle: (version: string) => `重启并更新到 ${version}？`,
    // How much the restart interrupts, from the server's count (at least one of the two is above zero).
    busy: (agents: number, taskSteps: number) =>
      `正在工作的有 ${[agents > 0 ? `${agents} 个 Agent` : '', taskSteps > 0 ? `${taskSteps} 个任务步骤` : ''].filter(Boolean).join(' 和 ')}，重启会打断它们。更新完 Loop Now 会自己重新打开。`,
    unknownWork: '没能确认有没有 Agent 在工作。重启会打断所有正在工作的 Agent 和任务步骤；更新完 Loop Now 会自己重新打开。',
    confirm: '重启并更新',
    cancel: '取消',
    // The window while the app stops to install.
    installingTitle: (version: string) => `正在安装新版本 ${version}`,
    installingBody: 'Loop Now 装好后会自己重新打开。',
    failedTitle: (version: string) => `没能装上新版本 ${version}`,
    failedDetail: (error: string) => `${error}\n\nLoop Now 已经接着用当前版本运行。可以去下载页手动安装新版本。`,
    download: '去下载页',
    close: '关闭',
  },
  git: {
    message: '需要 Git',
    detail: 'Loop Now 用 Git 拉取和提交代码，但这台 Mac 还没有安装命令行工具（/usr/bin/git 只是占位）。装好后重新打开 Loop Now。',
    install: '安装命令行工具',
    // Windows: no git.exe on PATH.
    detailWindows: 'Loop Now 用 Git 拉取和提交代码，但这台电脑的 PATH 里没有 git.exe。从 git-scm.com 安装 Git for Windows（保留"加入 PATH"的默认选项），装好后重新打开 Loop Now。',
    installWindows: '打开 git-scm.com',
    later: '以后再说',
  },
  page: {
    startingTitle: '正在启动 Loop Now',
    startingBody: '服务端就绪后会自动打开控制台。',
    failedTitle: '服务端没能启动',
    crashedTitle: '服务端多次崩溃，已停止重启',
    crashedBody: '5 分钟内崩溃超过 3 次。查看日志找到原因后，可以重试。',
    spawn: (bin: string, message: string) => `无法运行 ${bin}：${message}`,
    config: '服务端配置有误，详见下面的日志。',
    locked: '数据目录或工作根被另一个 Loop Now 服务端占用。先停掉它，或用 --profile 换一个配置。',
    exited: (exit: string) => `服务端在就绪前退出（${exit}）。`,
    exitCode: (code: number | null) => `退出码 ${code}`,
    exitSignal: (signal: string) => `信号 ${signal}`,
    timeout: (seconds: number) => `服务端 ${seconds} 秒内没有就绪。`,
    profileRoot: (root: string) => `配置目录：${root}`,
    noServerTitle: '找不到服务端',
    noServerBody: '开发模式下用 LOOP_NOW_DESKTOP_SERVER 指向 loop-server。',
    noProfileTitle: '开发模式需要选一个配置',
    noProfileBody: '用 --profile=<名字或临时目录> 或 LOOP_NOW_DESKTOP_PROFILE 启动，免得和装好的 Loop Now 共用默认配置。',
    badProfileTitle: '配置不可用',
    retry: '重试',
    logs: '打开日志',
  },
  // Why the chosen profile is unusable: the body of the status page under page.badProfileTitle (raised by profile.ts as LocalizedError).
  profile: {
    badName: (name: string) => `配置名只能用小写字母、数字、下划线与连字符，最长 32 个字符：${name}`,
    // The entry for the profile under profiles in desktop.json.
    notObject: (profile: string) => `desktop.json 的 profiles.${profile} 应是对象`,
    unknownKey: (profile: string, allowed: readonly string[], key: string) => `desktop.json 的 profiles.${profile} 只能写 ${allowed.join('、')}，不认识 ${key}`,
    // value is the offending value, already JSON-encoded.
    notAbsolute: (profile: string, key: string, value: string) => `desktop.json 的 profiles.${profile}.${key} 应是绝对路径：${value}`,
  },
}

const enUS: typeof zhCN = {
  state: {
    stopped: 'Stopped',
    starting: 'Starting…',
    running: 'Running',
    degraded: 'Database unavailable',
    restarting: 'Restarting…',
    failed: 'Failed to start',
    crashed: 'Stopped after repeated crashes',
    stopping: 'Stopping…',
  },
  tray: {
    profile: (name) => `Profile: ${name}`,
    defaultProfile: 'default',
    dirs: {
      workRoot: (path) => `work root ${path}`,
      dataDir: (path) => `data ${path}`,
      contextDir: (path) => `context ${path}`,
    },
    open: 'Open Window',
    browser: 'Open in Browser',
    logs: 'Show Logs',
    cli: 'Install Command Line Tool…',
    external: 'External Identity Connection…',
    update: (version) => `Version ${version} is available — Download…`,
    offer: (version) => `Version ${version} is available`,
    download: 'Download and Update',
    downloading: (version) => `Downloading version ${version}…`,
    downloaded: (version) => `Version ${version} downloaded — restart to update`,
    install: 'Restart and Update',
    autoUpdate: 'Download and Install Updates Automatically',
    restart: 'Restart Server',
    quit: 'Quit Loop Now',
  },
  cli: {
    moveFirst: 'Move Loop Now to the Applications folder first',
    moveFirstDetail: 'The command line tool links to the loopctl inside the app; while the app stays in Downloads or on a disk image, that link would break.',
    firstPromptTitle: 'Install the loopctl command line tool?',
    firstPromptDetail: (link) =>
      `loopctl lets you manage Loop Now from a terminal or from another AI tool such as Claude Code or Codex.\n\nInstall creates ${link}, a link to the loopctl bundled with Loop Now (you will be asked for an administrator password once). You can also install it any time from the menu bar or Global settings.`,
    firstPromptDetailWindows: (dir) =>
      `loopctl lets you manage Loop Now from a terminal or from another AI tool such as Claude Code or Codex.\n\nInstall adds ${dir} to your user PATH (no administrator password needed; new terminals can run loopctl). You can also install it any time from the tray icon or Global settings.`,
    later: 'Later',
    confirm: 'Install the loopctl command line tool?',
    confirmDetail: (link) => `This creates ${link}, a link to the loopctl that comes with Loop Now. You will be asked for an administrator password.`,
    replace: (link) => `${link} already exists`,
    replaceDetail: (points) => `It currently points to ${points}. Replace it with the loopctl that comes with Loop Now? You will be asked for an administrator password.`,
    install: 'Install',
    replaceButton: 'Replace',
    cancel: 'Cancel',
    done: 'loopctl is installed',
    already: 'loopctl is already installed',
    failed: 'Could not install loopctl',
    external: 'Next step: in a terminal, loopctl talks to Loop Now as an external identity. Create one and issue a token under “External identities” in the console, then open “External Identity Connection…” from the menu bar (or tray) for the setup command.',
    pathConfirm: 'Add loopctl to PATH?',
    pathConfirmDetail: (dir) => `This adds ${dir} to your user PATH (no administrator needed). New terminals can run loopctl; terminals already open need to be reopened.`,
    pathAlready: 'loopctl is already on PATH',
    pathAlreadyDetail: (dir) => `${dir} is already on your user PATH.`,
    pathDone: 'loopctl was added to PATH',
    pathDoneDetail: (dir) => `${dir} was added. New terminals can run loopctl; terminals already open need to be reopened.`,
    pathMissing: (dir) => `The user PATH was written, but ${dir} is not in it.`,
    add: 'Add',
  },
  external: {
    title: 'Connecting external identities and loopctl',
    detail: (url, caFile, command) =>
      `External TLS port (this computer only): ${url}\nCertificate (self-signed; pass it to loopctl with --ca-file): ${caFile}\n\nCreate an identity under “External Identities” in the console and issue a token (it starts with lne_), then run this in a terminal and paste the token followed by Enter:\n\n${command}\n\nThe port is remembered, so the address stays the same after a restart.`,
    copy: 'Copy Command',
    close: 'Close',
  },
  quit: {
    message: 'Quit Loop Now?',
    detail: 'This stops the server and every running Agent.',
    update: (version) => `Version ${version} installs as Loop Now quits, so the new version opens next time.`,
    confirm: 'Stop and Quit',
    cancel: 'Cancel',
  },
  update: {
    confirmTitle: (version) => `Restart and update to version ${version}?`,
    busy: (agents, taskSteps) => {
      const parts = [agents > 0 ? `${agents} ${agents === 1 ? 'Agent' : 'Agents'}` : '', taskSteps > 0 ? `${taskSteps} ${taskSteps === 1 ? 'task step' : 'task steps'}` : '']
      return `${parts.filter(Boolean).join(' and ')} ${agents + taskSteps === 1 ? 'is' : 'are'} working. Restarting interrupts them. Loop Now opens again after the update.`
    },
    unknownWork: 'Could not check whether any Agent is working. Restarting interrupts every Agent and task step that is; Loop Now opens again after the update.',
    confirm: 'Restart and Update',
    cancel: 'Cancel',
    installingTitle: (version) => `Installing version ${version}`,
    installingBody: 'Loop Now opens again once it is installed.',
    failedTitle: (version) => `Could not install version ${version}`,
    failedDetail: (error) => `${error}\n\nLoop Now keeps running the current version. You can download the new version and install it by hand.`,
    download: 'Open Download Page',
    close: 'Close',
  },
  git: {
    message: 'Git is required',
    detail: 'Loop Now uses Git to fetch and commit code, but the command line tools are not installed on this Mac (/usr/bin/git is only a placeholder). Reopen Loop Now once they are installed.',
    install: 'Install Command Line Tools',
    detailWindows: 'Loop Now uses Git to fetch and commit code, but there is no git.exe on this PC’s PATH. Install Git for Windows from git-scm.com (keep the default “add to PATH” option), then reopen Loop Now.',
    installWindows: 'Open git-scm.com',
    later: 'Not Now',
  },
  page: {
    startingTitle: 'Starting Loop Now',
    startingBody: 'The console opens as soon as the server is ready.',
    failedTitle: 'The server did not start',
    crashedTitle: 'The server kept crashing, so it was not restarted',
    crashedBody: 'It crashed more than 3 times in 5 minutes. Check the logs, then try again.',
    spawn: (bin, message) => `Could not run ${bin}: ${message}`,
    config: 'The server configuration is invalid; see the log below.',
    locked: 'Another Loop Now server is using this profile’s data directory or work root. Stop it, or use --profile to pick another profile.',
    exited: (exit) => `The server exited before it was ready (${exit}).`,
    exitCode: (code) => `exit code ${code}`,
    exitSignal: (signal) => `signal ${signal}`,
    timeout: (seconds) => `The server was not ready within ${seconds} seconds.`,
    profileRoot: (root) => `Profile directory: ${root}`,
    noServerTitle: 'Server not found',
    noServerBody: 'In development, point LOOP_NOW_DESKTOP_SERVER at loop-server.',
    noProfileTitle: 'Development needs a profile',
    noProfileBody: 'Start with --profile=<name or temporary directory> or LOOP_NOW_DESKTOP_PROFILE so the installed Loop Now keeps its default profile to itself.',
    badProfileTitle: 'Unusable profile',
    retry: 'Try Again',
    logs: 'Open Logs',
  },
  profile: {
    badName: (name) => `A profile name may only use lowercase letters, digits, underscores and hyphens, up to 32 characters: ${name}`,
    notObject: (profile) => `profiles.${profile} in desktop.json should be an object.`,
    unknownKey: (profile, allowed, key) => `profiles.${profile} in desktop.json may only set ${allowed.join(', ')}; unknown key: ${key}`,
    notAbsolute: (profile, key, value) => `profiles.${profile}.${key} in desktop.json should be an absolute path: ${value}`,
  },
}

export type Strings = typeof zhCN

export function stringsFor(language: string): Strings {
  return language.toLowerCase().startsWith('zh') ? zhCN : enUS
}

export function strings(): Strings {
  return stringsFor(app.getPreferredSystemLanguages()[0] ?? app.getLocale())
}

// An error the shell shows in its own UI, with its text taken from the tables above. It can be raised before the app is ready, when the
// language is not known yet (the profile is resolved then), so it carries how to render itself rather than the text: message is the
// English rendering (for the shell log and anything else that prints it), and text(strings()) is the one for the UI.
export class LocalizedError extends Error {
  constructor(private readonly render: (s: Strings) => string) {
    super(render(enUS))
    this.name = 'LocalizedError'
  }

  text(s: Strings): string {
    return this.render(s)
  }
}

// What the UI shows for an error: the localized text of a LocalizedError, otherwise its own message (e.g. a system error from Node or
// PowerShell's stderr).
export function errorText(err: Error, s: Strings): string {
  return err instanceof LocalizedError ? err.text(s) : err.message
}
