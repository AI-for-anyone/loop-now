// Permission modes (as T3): how often an Agent on a CLI asks before it acts, and the requests it sends to be approved.
export const permissions = {
  title: '批准模式',
  modes: {
    supervised: { name: '逐项批准', hint: '运行命令、改文件之前都先问你' },
    accept_edits: { name: '改文件不用问', hint: '改文件直接做，其他操作照样先问你' },
    auto: { name: '自动审查', hint: '由 CLI 自己的自动审查放行常规操作，拿不准的再问你' },
    full: { name: '完全放开', hint: '运行命令、改文件都不问你（以前一直是这样）' },
  },
  // Auto on a runtime that has no review of its own, keyed by runtime id: Pi runs by Loop Now's rules and a short check by its own model.
  autoByRuntime: {
    pi: '按 Loop Now 的规则：读文件、改工作文件夹里的文件直接做，危险的操作一定问你；拿不准的先让它自己的模型看一眼（多一次小的模型调用），不放心再问你',
  } as Record<string, string>,
  // With the person's own configuration on, keyed by runtime id: what the approvals do not cover.
  ownConfigByRuntime: {
    pi: '已用你本机的 Pi 配置：你自己装的 Pi 扩展也会运行，它们不受这里的批准限制',
  } as Record<string, string>,
  current: (mode: string) => `批准模式：${mode}`,
  // A runtime without the chosen mode runs it as Supervised, never as Full access.
  fallback: (runtime: string, mode: string) => `${runtime} 没有「${mode}」，会按「逐项批准」运行`,
  onlyFull: (runtime: string) => `${runtime} 不会请求批准，只能完全放开`,
  // A runtime that asks by its own rules (RuntimeCapabilities.permissionAsksByOwnRules), in any mode but Full access.
  ownRules: (runtime: string) => `${runtime} 按它自己的权限规则决定问什么，有些命令会直接执行；要每条都问，请用 Claude Code 或 Codex`,
  // The New Agent dialog, when the default mode is not Full access.
  newAgentOnlyFull: (runtime: string) => `${runtime} 不支持批准，这个 Agent 会完全放开`,
  nextMessage: '从下一条消息开始生效',
  saving: '正在保存…',
  saved: '已保存',
  // Settings: the default for new Agents.
  defaultTitle: '新 Agent 的批准模式',
  defaultHint: '只影响之后新建和导入的 Agent；已有的 Agent 在它们的配置页里改。',
  // The message box, at the bottom of the model picker.
  pickerTitle: '批准',
  // A request waiting for an answer, in the chat and the task node.
  request: {
    label: '等你批准',
    asks: (agent: string, kind: string) => `${agent} 想${kind}`,
    kinds: { command: '运行命令', file_change: '修改文件', tool: '使用工具', network: '访问网络', other: '做一件事', manage: '改项目或 Agent' },
    approve: '批准',
    reject: '拒绝',
    approving: '正在批准…',
    rejecting: '正在拒绝…',
    reasonLabel: '拒绝理由',
    reasonPlaceholder: '写下理由会拒绝它',
    reasonTold: { 'claude-code': '写下理由会拒绝它，并把理由告诉它', pi: '写下理由会拒绝它，并把理由告诉它' } as Record<string, string>,
    reasonNotTold: (runtime: string) => `${runtime} 收不到理由，理由只记在这个请求上`,
    rejectWithReason: '拒绝并说明',
    waiting: (count: number) => `${count} 个请求在等你批准，回复先停在这里`,
    alsoInInbox: '收件箱里也有这个问题，在哪边回答都行',
    answeredElsewhere: (outcome: string) => `已在别处回答：${outcome}`,
    states: { pending: '等待中', approved: '已批准', rejected: '已拒绝', cancelled: '已取消' },
    reason: (text: string) => `理由：${text}`,
    stopRejects: '停止回复会拒绝所有还在等的请求',
    show: '去看看',
    cancelReasons: { reply_stopped: '回复被停止', reply_ended: '回复结束了', process_exited: 'CLI 退出了' } as Record<string, string>,
    // A browser action (Loop Now's browser tools): what it does, where, and "Allow on this site".
    browser: {
      badge: 'Chrome',
      asks: {
        open: (agent: string, target: string) => `${agent} 想打开 ${target}`,
        navigate: (agent: string, target: string) => `${agent} 想去 ${target}`,
        click: (agent: string, target: string) => `${agent} 想点击“${target}”`,
        type: (agent: string, target: string) => `${agent} 想在“${target}”里输入`,
        press_key: (agent: string, target: string) => `${agent} 想按 ${target}`,
        upload: (agent: string, target: string) => `${agent} 想上传 ${target}`,
        close: (agent: string, target: string) => `${agent} 想关掉“${target}”`,
      } as Record<string, (agent: string, target: string) => string>,
      asksPlain: {
        open: (agent: string) => `${agent} 想打开一个网页`,
        navigate: (agent: string) => `${agent} 想去别的网页`,
        click: (agent: string) => `${agent} 想在网页上点击`,
        type: (agent: string) => `${agent} 想在网页上输入`,
        press_key: (agent: string) => `${agent} 想在网页上按键`,
        upload: (agent: string) => `${agent} 想往网页上传文件`,
        close: (agent: string) => `${agent} 想关掉一个标签`,
      } as Record<string, (agent: string) => string>,
      site: (site: string) => `网站：${site}`,
      approve: '允许',
      approving: '正在允许…',
      approveSite: '这个网站都允许',
      approvingSite: '正在允许…',
      approveSiteHint: (site: string) => `以后 ${site} 上的点击、输入、按键、上传都不再问，可以在 设置 › 浏览器 里撤销`,
    },
  },
  // Inbox: a question of kind permission.
  inbox: {
    title: (agent: string) => `${agent} 请求批准`,
    open: '去对话里看',
    badge: '请求批准：回答就是批准或拒绝，写下理由会拒绝它',
    cancelled: '已取消：还没回答，回复就结束了',
  },
  desktop: {
    title: (agent: string) => `${agent} 请求批准`,
  },
} as const
