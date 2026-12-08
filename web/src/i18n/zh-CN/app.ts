export const app = {
  title: 'Loop Now 控制台',
  brand: 'LOOP NOW',
  // Connection status at the bottom of the left sidebar; the section name reuses
  // settings.health, and database unavailable reuses settings.healthDegraded.
  topbar: { connected: '已连接', unreachable: '无法连接', checking: '检查中…' },
  // The strip at the top of the demo console (loop-now.app/demo, a build with VITE_LOOP_NOW_DEMO): sample data, canned
  // replies, nothing runs.
  demo: {
    label: '演示',
    body: '这里的一切都不会真的运行：示例数据，写好的回复。',
    install: '安装 Loop Now',
  },
} as const

export const connection = {
  // Kept distinct from the “无法连接服务端” (Can't reach the server) shown when individual
  // requests fail, so the global notice can be told apart when both appear.
  unreachableTitle: '无法连接到服务端',
  unreachableBody: (apiBase: string, origin: string) =>
    `控制台访问的服务端地址是 ${apiBase}。可能的原因：服务端没有启动；或者当前控制台地址 ${origin} 不在服务端允许的来源中（LOOP_NOW_CONSOLE_ORIGINS）。`,
  unreachableBodyRemote: (origin: string) =>
    `无法连接到 ${origin}。运行 Loop Now 的电脑可能已离线、休眠，或者“允许从手机访问”已关闭。`,
} as const
