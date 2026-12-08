// Left sidebar and main-area page header copy (Simplified Chinese).
export const shell = {
  nav: '主导航',
  global: '全局',
  search: {
    global: '搜索项目与 Agent',
    placeholder: '搜索',
    noMatch: '没有匹配的项目或 Agent',
    shortcut: '⌘K',
  },
  items: {
    overview: '概览',
    tasks: '任务',
    terminal: '终端',
    folder: '项目文件夹',
    projectSettings: '项目设置',
    plugins: '插件市场',
    skills: 'Skills 库',
    stats: '统计',
    identities: '外部身份',
    settings: '全局设置',
  },
  // In-progress count next to Tasks: tasks preparing, running or waiting for a reply across all projects; running includes
  // preparing, and a part that is zero is left out.
  activeTasks: (count: number, running: number, waiting: number) => {
    const parts = [running > 0 ? `${running} 个执行中` : '', waiting > 0 ? `${waiting} 个等待回复` : ''].filter(Boolean)
    return `${count} 个任务进行中${parts.length > 0 ? `（${parts.join('，')}）` : ''}`
  },
  groups: {
    agents: 'Agent',
    projects: '项目',
    platformAgents: '平台 Agent',
    platform: '平台管理',
  },
  tree: {
    newProject: '新建项目',
    expandProject: (name: string) => `展开 ${name}`,
    collapseProject: (name: string) => `折叠 ${name}`,
    projectAgents: (name: string) => `${name} 的 Agent`,
    newAgentIn: (name: string) => `在 ${name} 中新建 Agent`,
    newPlatformAgent: '新建平台 Agent',
    projectActions: (name: string) => `${name} 更多操作`,
  },
  userMenu: {
    trigger: (name: string) => `账号与设置：${name}`,
    settings: '设置',
    signedInLine: (online: boolean, stateLabel: string) => (online ? 'Loop Now 账号 · 本机在线' : `Loop Now 账号 · ${stateLabel}`),
    signedInHeader: '已登录 Loop Now 账号',
    notSignedIn: '没登录 Loop Now 账号',
    connectedLocal: '已连接本机服务',
  },
  update: {
    label: '新版本',
    available: (version: string) => `新版本 ${version} 可以更新`,
    download: '下载并更新',
    downloadFailed: '没下载成功，可以再试一次。',
    downloading: (version: string) => `正在下载新版本 ${version}…`,
    percent: (percent: number) => `${percent}%`,
    downloaded: (version: string) => `新版本 ${version} 已下载，重启后更新`,
    restart: '重启并更新',
    restarting: '正在重启…',
  },
  chips: {
    busy: '回复中',
  },
  noProjects: '还没有项目',
  menu: '打开导航',
  closeMenu: '关闭导航',
  settingsShortcut: (mac: boolean) => (mac ? '⌘,' : 'Ctrl+,'),
  sidebarShortcut: (mac: boolean) => (mac ? '⌘B' : 'Ctrl+B'),
  paletteShortcut: (mac: boolean) => (mac ? '⌘K' : 'Ctrl+K'),
  routeError: {
    title: '页面加载出错',
    hint: '当前页面遇到了未预期的错误，你可以返回概览或重新加载。',
    home: '返回概览',
    reload: '重新加载',
  },
  collapseNav: '收起导航',
  expandNav: '展开导航',
  palette: {
    title: '命令面板',
    open: '打开命令面板',
    placeholder: '跳转到项目、Agent 或页面…',
    empty: '没有匹配的结果',
    groups: {
      projects: '项目',
      agents: 'Agent',
      pages: '页面',
    },
    hints: {
      navigate: '选择',
      select: '打开',
      close: '关闭',
      current: '当前',
    },
  },
  resizeSidebar: '调整侧边栏宽度',
  // Location trail in the main-area page header: project › Agent › name.
  breadcrumb: '页面位置',
  agentCrumb: 'Agent',
  platformAgentCrumb: '平台 Agent',
} as const
