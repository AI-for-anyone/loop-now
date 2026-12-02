import type { components } from '@/api/schema.gen'

type S = components['schemas']

export const settings = {
  title: '全局设置',
  tabs: {
    nav: '全局设置分组',
    general: '常规与外观',
    runtimes: '运行时',
    workspace: '工作区与本机模式',
    devices: '远程访问',
    browser: '浏览器',
    server: '服务端与诊断',
  },
  workspaceViews: {
    label: '工作区与本机模式视图',
    localMode: '本机模式',
    folder: '全局文件夹',
  },
  // The UI language is saved only in this browser; it isn't server config.
  language: { title: '界面语言', hint: '只影响这个浏览器；切换后页面会重新加载。' },
  // Theme and color mode are stored only in this browser and take effect immediately without reloading.
  appearance: {
    title: '外观',
    hint: '只保存在当前浏览器，切换立即生效，不会中断对话。',
    skinLabel: '主题',
    modeLabel: '外观模式',
    lightOnlyHint: '该主题仅支持浅色模式。',
    skins: {
      mono: {
        name: '极简黑白',
        description: '纯净高对比单色工作台，支持浅色、深色与跟随系统。',
      },
      plate: {
        name: '孔版印刷（经典）',
        description: '原版暖纸、墨蓝与荧光套印风格（仅浅色）。',
      },
    },
    modes: {
      system: '跟随系统',
      light: '浅色',
      dark: '深色',
    },
  },
  // Page header meta: server version and connection status.
  product: (version: string) => `Loop Now ${version}`,
  serverStatus: { ok: '服务端连接正常', degraded: '服务端数据库不可用' },
  readonlyHint: '本机模式与文件夹可在这里修改；服务端的环境配置保持只读。',
  organization: '默认组织',
  project: '默认项目',
  server: '服务端',
  apiBase: 'API 地址',
  health: '连接状态',
  healthOk: '正常',
  healthDegraded: '数据库不可用',
  database: '数据库',
  walWarning: '数据库日志文件过大，通常是有长时间未结束的读取。服务仍可用，稍后会自动整理。',
  dependency: (name: string, state: string) => `${name}：${state}`,
  cliTemplates: 'CLI 模板',
  version: '版本',
  install: {
    not_installed: '未安装',
    installing: '安装中',
    installed: '已安装',
    failed: '安装失败',
    unsupported_platform: '无当前平台安装包',
  } satisfies Record<S['CliTemplate']['install']['status'], string>,
  // Who writes with AI (Prompt drafts): Automatic, or one CLI with its own login on this computer and a model of it.
  writing: {
    title: 'AI 帮写',
    hint: '写 Prompt 时点「AI 帮写」，就由这里选的命令行工具来写。它用自己在这台电脑上的登录，不会新建 Agent。',
    who: '由谁来写',
    automatic: '自动',
    // Under "Automatic" in the rail: who that is now, or the rule while another one is chosen.
    now: (name: string) => `现在是 ${name}`,
    firstReady: '第一个能用的',
    noneReady: '都还不能用',
    automaticBody: '用这台电脑上第一个能用的命令行工具，挑它一个又小又快的模型来写。',
    writesNow: '现在由它来写',
    useAutomatic: '改用自动',
    usingAutomatic: '正在用自动',
    thinkingNote: '自动时不用选档位',
    noWriter: '这台电脑上还没有能用来写的命令行工具。先在「Agent 运行时」里装好一个并登录。',
    toRuntimes: '去 Agent 运行时',
    fellBack: (chosen: string, writer: string) => `你选的 ${chosen} 现在用不了，暂时由 ${writer} 来写。`,
  },
  cli: {
    title: '命令行工具 loopctl',
    description: '在终端里，或通过 Claude Code、Codex 等其他 AI 工具管理 Loop Now。',
    status: {
      installed: '已安装',
      not_installed: '未安装',
      other: '指向别处',
      unavailable: '当前不可用',
    },
    install: '安装',
    replace: '替换',
    installing: '安装中…',
    checking: '正在检查状态…',
    retry: '重试',
    symlinkHint: (location: string) => `会在 ${location} 创建链接，需要输入一次管理员密码。`,
    pathHint: (dir: string) => `会把 ${dir} 加进你的用户 PATH（不需要管理员密码）。`,
    installedSymlink: (location: string) => `已链接到 ${location}。`,
    installedPath: (dir: string) => `${dir} 已在你的用户 PATH 中。已经开着的终端重开后即可直接运行 loopctl。`,
    otherLink: (location: string, points: string) => `${location} 当前指向 ${points}。`,
    otherFile: (location: string) => `${location} 已存在，但不是指向当前 Loop Now 的链接。`,
    moveFirst: '请先把 Loop Now 移到“应用程序”文件夹再安装；应用留在下载目录或磁盘映像里时，链接会失效。',
    notPackaged: '开发模式未启用命令行工具安装；打包后的桌面版可在这里一键安装。',
    checkFailed: '无法检查 loopctl 安装状态。',
    installFailed: '安装 loopctl 失败。',
    nextStepLead: '下一步：在终端里，loopctl 以外部身份连接 Loop Now。先到',
    nextStepIdentities: '外部身份',
    nextStepTail: '创建身份并签发令牌，再点菜单栏（托盘）里的“外部身份连接方式…”获取配置命令。',
    browserWhere: (version: string) =>
      `服务端发行包里，loopctl 位于 loop-server 旁的 loopctl-dist/${version}/loopctl-<系统>-<架构>；源码构建可通过 go build ./cmd/loopctl 得到。`,
    browserCommandLabel: '放到 PATH 的命令',
    browserCommand: (version: string) =>
      `sudo ln -sfn /path/to/loopctl-dist/${version}/loopctl-<os>-<arch> /usr/local/bin/loopctl`,
    browserNextStepLead: '装好后，到',
    browserNextStepTail: '创建外部身份并签发令牌，再用 loopctl config set 连接服务端的对外 TLS 端口。',
  },
} as const
