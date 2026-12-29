import { formatClock, formatDayClock, formatMonthDay } from './format'

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

// The left side of the console: what waits for the person, projects with their running tasks and Agents, each with one line on
// what it does, and the cards that answer on the spot.
export const leftSide = {
  // How long something has waited or run.
  since: (ms: number) => (ms < minute ? '刚刚' : ms < hour ? `${Math.floor(ms / minute)} 分` : ms < day ? `${Math.floor(ms / hour)} 小时` : `${Math.floor(ms / day)} 天`),
  // When something happened: minutes ago, the time today, the weekday this week, else the date.
  when: (at: string, now: number) => {
    const ms = now - Date.parse(at)
    if (ms < minute) return '刚刚'
    if (ms < hour) return `${Math.floor(ms / minute)} 分`
    const date = new Date(at)
    const today = new Date(now)
    const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / day)
    if (days <= 0) return formatClock(at, false)
    if (days === 1) return '昨天'
    return days < 7 ? weekdays[date.getDay()] : formatMonthDay(at)
  },
  waiting: {
    title: '等你',
    count: (count: number) => `${count} 件事在等你`,
    more: (count: number) => `还有 ${count} 个`,
    less: '收起',
    shortcut: (mac: boolean) => (mac ? '⌘J' : 'Ctrl+J'),
    kinds: { approval: '要你批准', question: '问你', message: '一条消息' },
    wants: { command: '想运行命令', file_change: '想改文件', tool: '想用工具', network: '想访问网络', other: '想做一件事', manage: '想改项目或 Agent' },
    inTask: (who: string, number: number) => `${who} · #${number}`,
    from: (who: string, what: string) => `${who} · ${what}`,
    // The second line of a message that asks nothing, which tells it from a question. In its row the words stand on their own, so that
    // a long name is cut and not they.
    wroteWords: '发来消息',
    wrote: (who: string, task: string | null) => (task ? `${who} 发来消息 · ${task}` : `${who} 发来消息`),
  },
  // One line on what an Agent does now or did last.
  line: {
    approval: '停住了，要你批准',
    question: '等你回答',
    command: (text: string) => `在跑 ${text}`,
    tool: (text: string) => `在用 ${text}`,
    thinking: '在想',
    // What it does in a task, for the tooltip.
    inTask: (number: number, step: string) => (step ? `在做 #${number}：${step}` : `在做 #${number}`),
    waitsInTask: (number: number, step: string) => (step ? `停在 #${number}：${step}，等你` : `停在 #${number}，等你`),
    failed: (text: string | null) => (text ? `没做完：${text}` : '没做完'),
    restarted: '服务重启，回复断了',
    done: '做完了',
    never: '还没聊过',
    sleeping: (at: string) => `睡到 ${formatDayClock(at)}`,
  },
  // The status in words, for screen readers and tooltips.
  status: {
    wait: '在等你',
    busy: '在忙',
    failed: '没做完，还没看',
    fresh: '有新回复，还没看',
    sleep: '在睡',
    ago: (time: string) => `最近一次：${time}`,
  },
  task: {
    heading: '任务',
    list: (name: string) => `${name} 正在做的任务`,
    label: (number: number, title: string) => `#${number} ${title}`,
    preparing: '在准备',
    doing: (who: string, step: string) => `${who} · ${step}`,
    doingStep: (step: string) => `在做：${step}`,
    several: (count: number) => `${count} 步同时在做`,
    waitsAt: (step: string) => (step ? `停在${step}，等你` : '等你'),
    waits: (step: string) => (step ? `停在${step}，在等` : '在等'),
    blocked: '卡住了',
    more: (count: number) => `还有 ${count} 个任务`,
    steps: (done: number, total: number) => `共 ${total} 步，做完 ${done} 步`,
    // The status in words, for screen readers and tooltips, and the time beside it.
    status: { wait: '在等你', busy: '在做', failed: '卡住了', fresh: '有新消息，还没看', rest: '在等' },
    created: (time: string) => `创建：${time}`,
  },
  project: {
    waits: '里面有事在等你',
    agents: (count: number) => `${count} 个 Agent`,
  },
  create: {
    button: '新建',
    label: '新建…',
    shortcut: '⌘N',
    message: (name: string) => `给 ${name} 发消息`,
    messageHint: (project: string) => `${project} 的 Manager，说一句就行`,
    agent: '新建 Agent',
    agentHint: (project: string) => `放在 ${project} 里`,
    platformAgent: '新建平台 Agent',
    project: '新建项目',
  },
  search: '搜索',
  // The card beside the left side, and the ask on top of the message box.
  ask: {
    wants: { command: '想运行一条命令', file_change: '想修改文件', tool: '想使用一个工具', network: '想访问网络', other: '想做一件事', manage: '想改项目或 Agent' },
    ago: (ms: number) => (ms < minute ? '刚刚' : ms < hour ? `${Math.floor(ms / minute)} 分钟前` : ms < day ? `${Math.floor(ms / hour)} 小时前` : `${Math.floor(ms / day)} 天前`),
    inTask: (who: string, number: number, title: string) => `${who} · #${number} ${title}`,
    openChat: '打开对话',
    openTask: '打开任务',
    rejectWith: '不批准？直接告诉它该怎么做',
    rejectNoted: '不批准？写下理由',
    write: '或者自己写一句',
    writeOnly: '写下你的回答',
    send: '发送',
    wrote: (who: string) => `${who} 发来消息`,
    writeBack: '回一句',
    gotIt: '知道了',
    sent: (words: string) => `已发送：${words}`,
    stepClosed: '这一步现在收不到消息，这句话没有发出去。',
    position: (index: number, total: number) => `${index} / ${total}`,
    loading: '正在读取…',
    gone: '这件事已经不用你管了。',
    elsewhere: '已经在别处处理了。',
    elsewhereAs: (outcome: string) => `已经在别处处理了：${outcome}。`,
    boxHint: '发送就是不批准，并把这句话告诉它',
    chooseHint: '选一个，或者在下面写一句',
    questionPointer: '在下面等你回答',
    writeHint: '在下面写你的回答',
  },
} as const
