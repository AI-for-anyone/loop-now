import type { components } from '@/api/schema.gen'
import { formatClock, formatDayClock, formatElapsed, formatMonthDay, formatCount } from './format'

type S = components['schemas']

export const overview = {
  title: '概览',
  // Ticking duration and token count, shared by the overview and the run log.
  elapsed: (ms: number) => formatElapsed(ms),
  tokens: (count: number) => formatCount(count),
  live: '运行状态实时更新中',
  sectionFailed: (section: string) => `${section}加载失败`,
  sectionFailedBody: (reason: string) => `${reason}，其他部分照常显示。`,
  requestId: '请求编号',
  pendingMore: (count: number) => `展开其余 ${count} 条`,
  pendingLess: '收起',
  actions: {
    import: '导入',
  },
  tabs: {
    label: '概览分区',
    agents: 'Agent',
    issues: '24h 异常',
    usage: '用量',
  },
  kpi: {
    issues: '24h 异常',
    issuesZero: '无异常',
    todayTokens: '今日 token',
    statsLink: '统计',
  },
  empty: {
    title: '还没有 Agent。',
    body: '新建一个 Agent 后，这里会显示它的运行状态、用量和异常。',
  },
  run: {
    title: '运行状态',
    lastChange: (time: string) => `实时 · 最近一次变化 ${formatClock(time)}`,
    summaryLabel: '运行状态汇总',
    busy: '回复中',
    idle: '空闲',
    queued: '排队中',
    queuedNote: (interrupt: number, normal: number) => `打断 ${interrupt} 条 · 普通 ${normal} 条`,
    names: (names: string[], total: number) => (total > names.length ? `${names.join('、')} 等 ${total} 个` : names.join('、')),
    tableLabel: 'Agent 运行状态',
    columns: { agent: 'Agent', state: '状态', run: '当前回复', queue: '排队', process: '进程' },
    runMeta: (status: string, elapsed: string, version: number) => `status=${status} · 已用 ${elapsed} · 配置 v${version}`,
    last: {
      completed: '上一条已完成',
      failed: (reason: string) => `上一条失败：${reason}`,
      user_interrupt: '上一条已打断',
      server_restart: '上一条服务端重启中断',
    },
    lastMeta: (time: string, field: string) => `${formatDayClock(time)} · ${field}`,
    noRun: '还没有回复',
    queueDetail: (interrupt: number, normal: number) => `打断 ${interrupt} · 普通 ${normal}`,
    queueTotal: (total: number, interrupt: number, normal: number) => `排队 ${total} 条：打断 ${interrupt} 条，普通 ${normal} 条`,
    process: {
      busy: '运行中',
      idle: '待命',
      starting: '启动中',
      stopped: '已停止',
    } satisfies Record<S['ProcessState'], string>,
    pid: (pid: number) => `PID ${pid}`,
    uptime: (startedAt: string, elapsed: string) => `启动于 ${formatClock(startedAt)} · 已运行 ${elapsed}`,
    exitMeta: (time: string, reason: string) => `${formatDayClock(time)} · ${reason}`,
    neverStarted: '还没有启动过',
    exit: {
      fork_snapshot: '为任务分叉固定会话',
      idle_timeout: '空闲超时退出',
      config_changed: '配置修改后停止',
      evicted: '进程数已到上限，让出名额',
      released: 'Agent 删除时停止',
      shutdown: '服务端停止时退出',
      abort_timeout: '打断超时后强制结束',
      // A platform command stopped the idle process; console_export appears only in old
      // records (earlier, /export html started a temporary process for the export).
      session_reset: '重开会话（/new）后停止',
      console_reload: '重新加载（/reload）时停止',
      session_resumed: '恢复会话（/resume）后停止',
      console_export: '导出会话用完后停止',
      // Its CLI updated itself on this computer; the next message started it again on the new version.
      cli_updated: 'CLI 更新了，停下换新版本',
      unexpected_exit: '意外退出',
    } satisfies Record<S['ProcessExit']['reason'], string>,
  },
  usage: {
    title: '用量',
    unit: '单位：token',
    // Small yellow tag after the most-used row in the usage bars.
    most: '最多',
    rangeLabel: '时间段',
    dimensionLabel: '统计维度',
    ranges: { today: '今天', week: '本周', month: '近 30 天' },
    dimensions: { agent: '按 Agent', model: '按模型' },
    total: (range: string) => `${range}合计`,
    parts: { input: '输入', output: '输出', cacheRead: '缓存读取', cacheWrite: '缓存写入' },
    barNote: '条形长度按总 token（含输入、输出与缓存）比例显示。把鼠标放在一行上或用 Tab 聚焦一行查看明细。',
    fullAnalytics: '在统计页查看完整分析',
    detail: (input: string, output: string, cacheRead: string, cacheWrite: string, total: string) =>
      `输入 ${input} · 输出 ${output} · 缓存读取 ${cacheRead} · 缓存写入 ${cacheWrite} · 合计 ${total}`,
    unknownModel: '未知模型',
    deleted: '已删除',
    model: (provider: string, model: string) => `${provider} / ${model}`,
    empty: (range: string) => `${range}还没有用量。`,
    emptyHint: 'Agent 回复后，这里按 Agent 和模型统计 token。',
  },
  anomalies: {
    title: '异常与失败',
    count: (count: number) => `最近 24 小时 · ${count} 条`,
    kind: {
      run_failed: '失败',
      run_interrupted: '已打断',
      server_restart: '服务端重启中断',
    } satisfies Record<S['AnomalyKind'], string>,
    reason: (reason: string, message: string | null) => (message ? `${reason}：${message}` : reason),
    interruptedReason: '人发送打断消息，终止了这条回复。',
    restartReason: '服务端在回复过程中重启，回复未完成。',
    view: '查看回复',
    // Failed manual compaction (Anomaly.compaction is not null): the stamp and the actions switch
    // to compaction wording, and the command of this compaction is written after the reason.
    compactionFailed: '压缩失败',
    viewCompaction: '查看压缩',
    loadMore: '加载更多',
    empty: '最近 24 小时没有异常。',
    today: '今天',
    yesterday: '昨天',
    day: (time: string) => formatMonthDay(time),
    time: (time: string) => formatClock(time, false),
  },
} as const
