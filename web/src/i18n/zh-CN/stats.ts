import { formatCompact, formatCount as grouped, formatMonthDayClock } from './format'

// Stats page (second design draft). How numbers and durations are written lives here too: tokens
// use K / M / B (matching the English UI), durations switch to seconds, minutes or hours depending on size.
const oneDecimal = (value: number) => grouped(Math.round(value * 10) / 10)

export const stats = {
  title: '统计',
  tabs: {
    label: '统计分区',
    usage: '用量与成本',
    reliability: '可靠性与速度',
    diagnostics: '排查与诊断',
  },
  global: '全局',
  platform: '平台',
  rangeLabel: '时间范围',
  ranges: { today: '今天', week: '近 7 天', month: '近 30 天' },
  scopeLabel: '范围',
  allProjects: '全部项目',
  projectGroup: '项目',
  missingProject: (name: string) => `${name}（找不到）`,
  today: '今天',
  day: (month: number, date: number) => `${month}/${date}`,
  shortDay: (date: number) => String(date),
  hour: (hour: number) => `${hour} 点`,
  window: (from: string, to: string) => `${from} – ${to}`,
  empty: '这段时间没有记录',
  none: '—',
  total: '合计',

  // Tokens use K / M / B (matching the English UI) from 1,000 up; below 1,000 the count is written out as is.
  wan: (tokens: number) => {
    const count = Math.round(tokens)
    return count < 1000 ? `${grouped(count)} token` : formatCompact(count)
  },
  wanAxis: (wan: number) => formatCompact(Math.round(wan * 10_000)),
  number: (n: number) => grouped(n),
  count: (n: number) => `${grouped(n)} 次`,
  items: (n: number) => `${grouped(n)} 个`,
  percent: (rate: number) => `${oneDecimal(rate * 100)}%`,
  wholePercent: (rate: number) => `${Math.round(rate * 100)}%`,
  usd: (usd: number) => `$${usd < 10 ? usd.toFixed(2) : grouped(Math.round(usd))}`,
  // Waits and intervals: seconds under 1 minute, minutes (one decimal place) under 1 hour, hours beyond that.
  seconds: (s: number) => (s < 60 ? `${grouped(Math.round(s))} 秒` : s < 3600 ? `${oneDecimal(s / 60)} 分` : `${oneDecimal(s / 3600)} 小时`),
  // Turn duration: written like “1 分 40 秒” (1 min 40 s).
  clock: (s: number) => {
    const total = Math.round(s)
    if (total < 60) return `${total} 秒`
    if (total < 3600) return total % 60 ? `${Math.floor(total / 60)} 分 ${total % 60} 秒` : `${total / 60} 分`
    const minutes = Math.round((total % 3600) / 60)
    return minutes ? `${Math.floor(total / 3600)} 小时 ${minutes} 分` : `${Math.floor(total / 3600)} 小时`
  },
  // How long you take to reply and how long it waited: rounded to whole minutes, in hours from two hours up.
  minutes: (s: number) => (s < 60 ? '不到 1 分钟' : s < 7200 ? `${Math.round(s / 60)} 分钟` : `${oneDecimal(s / 3600)} 小时`),

  kpis: {
    label: '关键指标',
    unrequested: '无人要求的消耗',
    unrequestedDelta: (wakes: number, tokens: string) => `定时唤醒 ${grouped(wakes)} 次，${tokens}`,
    context: '每次回复平均上下文',
    contextDelta: (compactions: number, top: { name: string; compactions: number } | null, manualOnly: 'none' | 'some' | 'all') => {
      const count = `压缩 ${grouped(compactions)} 次${manualOnly === 'all' ? '（只含手动）' : manualOnly === 'some' ? '（部分只含手动）' : ''}`
      return top ? `${count}，${top.name} 占 ${grouped(top.compactions)}` : count
    },
    contextManualTitle: (all: boolean) =>
      all ? '这些 Agent 用的工具不报告自己做的自动压缩，这里只数了手动 /compact。' : '有的 Agent 用的工具不报告自己做的自动压缩，它们只数了手动 /compact。',
    wait: '发出去多久开始回 p50',
    waitDelta: (p90: string) => `p90 ${p90}`,
    failures: '失败 + 中断',
    failuresDelta: (failed: number, interrupted: number) => `失败 ${grouped(failed)}，中断 ${grouped(interrupted)}`,
    questions: '等你回答',
    questionsDelta: (avg: string | null, pending: number) =>
      [avg && `你平均 ${avg}回`, pending ? `现在 ${pending} 个在等` : '现在没有在等的'].filter(Boolean).join('，'),
    tokens: 'token 合计',
    tokensDelta: (cost: string | null, hit: string | null) =>
      [cost && `估算 ${cost}`, hit && `缓存命中 ${hit}`].filter(Boolean).join('，'),
    tokensCostDelta: (cost: string | null) => (cost ? `按 API 单价估算 ${cost}` : '无可估算单价的模型'),
    cacheHit: '缓存命中率',
    cacheHitDelta: (cached: string, input: string) => `缓存读 ${cached} / 输入 ${input}`,
    completion: '完成率',
    completionDelta: (runs: number) => `共 ${grouped(runs)} 回合`,
  },

  origins: {
    title: (hourly: boolean) => (hourly ? '每小时用量，按谁触发' : '每天用量，按谁触发'),
    unit: 'token',
    console: '你发的消息',
    sleepWake: '定时唤醒',
    agents: 'Agent 互相提醒 / 任务',
    other: '其他',
    label: (share: string | null) => `每个时段的 token 用量按触发来源的堆叠柱状图${share ? `，定时唤醒占 ${share}` : ''}`,
  },

  wakes: {
    title: '谁在睡醒后烧钱',
    summary: (count: number, tokens: string) => `定时唤醒 ${grouped(count)} 次，共 ${tokens}`,
    once: '只醒了 1 次',
    every: (interval: string) => `每 ${interval}醒一次`,
    everyMinutes: (n: number) => `${n} 分钟`,
    everyHours: (n: number) => `${n} 小时`,
    everyDays: (n: number) => `${n} 天`,
    row: (cadence: string, avg: string) => `${cadence}，每次 ${avg}`,
    note: (name: string, avg: string, times: number | null) =>
      times ? `${name} 每次醒来平均 ${avg}，是其他 Agent 的 ${times} 倍。` : `${name} 每次醒来平均 ${avg}。`,
    prompt: '去看它的提示词',
    none: '这段时间没有定时唤醒。',
  },

  context: {
    title: '每次回复吃多少上下文',
    unit: '每次模型调用送进去的输入，含缓存读写（token）',
    compactions: (n: number) => `压缩 ${grouped(n)} 次`,
    manualCompactions: (n: number) => `压缩 ${grouped(n)} 次（只含手动）`,
    manualTitle: '它用的工具不报告自己做的自动压缩，这里只数了手动 /compact。',
    partlyManualCompactions: (n: number) => `压缩 ${grouped(n)} 次（部分只含手动）`,
    partlyManualTitle: '这段时间它有一部分回复用的工具不报告自己做的自动压缩，那部分只数了手动 /compact。',
    noRepliesTitle: '这段时间它没有回复，只有压缩。',
    reopen: '该重开',
    reopenTitle: '平均上下文超过 120K token',
    note: '超过 120K 就该考虑让它重开会话；压缩次数越多，说明它越常把早先的东西忘掉。',
    none: '这段时间没有模型调用。',
    notReported: '未上报',
    notReportedTitle: '这段时间它的回复没有说调用了几次模型，算不出每次的平均。',
  },

  questions: {
    title: '等你回答',
    unit: 'Agent 问你的问题',
    asked: (range: string) => `${range}提问`,
    avg: '你平均多久回',
    max: '最久等了',
    pending: '现在还在等的',
    longestWait: (time: string) => `最久等了 ${time}`,
    waited: (time: string) => `等了 ${time}`,
    noPending: '现在没有在等你回答的问题。',
  },

  wait: {
    title: '发出去多久开始回',
    p50: '一半在此之内（p50）',
    p90: '九成（p90）',
    p50Short: 'p50',
    p90Short: 'p90',
    note: 'p90 高通常是排队：它正在回别的，你的消息在等。',
    label: '从你发消息到 Agent 开始回复的等待时长，p50 与 p90 折线',
    none: '这段时间你没有发消息。',
  },

  outcomes: {
    title: '回复结果',
    unit: (hourly: boolean) => (hourly ? '每小时回合数' : '每天回合数'),
    completed: '完成',
    interrupted: '被打断 / 停止',
    failed: '失败',
    note: (range: string, runs: number, rate: string | null) => `${range}共 ${grouped(runs)} 回合${rate ? `，完成 ${rate}` : ''}。`,
    label: (rate: string | null) => `每个时段的回复结果堆叠柱状图${rate ? `，完成率 ${rate}` : ''}`,
  },

  reasons: {
    title: '没完成的原因',
    total: (n: number) => `共 ${grouped(n)} 次`,
    kinds: { interrupted: '打断', stopped: '停止', failed: '失败' },
    // Wording for end reasons and error codes; unknown ones show the code as is.
    codes: {
      user_interrupt: '你发了打断消息',
      user_stopped: '你按了停止',
      server_restart: '服务重启，回复中断',
      abort_timeout: '打断超时被强制结束',
      credential_unavailable: '凭证不可用',
      cli_install_failed: 'CLI 安装失败',
      workspace_sync_failed: '工作区同步失败',
      session_missing: '会话找不到了',
      pi_start_failed: 'Pi 启动失败',
      pi_exited: 'Pi 进程异常退出',
      pi_error: '模型服务报错，重试后仍失败',
      internal_error: '服务端内部错误',
      plugin_blocked: '插件阻止了这一轮',
      image_unsupported: '模型不支持图片',
      // Counted across Agents and runtimes, so these name no runtime.
      runtime_unavailable: '本机的运行时用不了',
      runtime_login_required: '运行时没登录或登录已失效',
      runtime_start_failed: '运行时没能启动',
      runtime_exited: '运行时进程意外退出',
      runtime_error: '运行时报错',
      model_not_listed: '运行时的模型清单里没有 Agent 的模型',
      sleep_superseded: 'sleep 到期安排被新工作承接',
      sleep_invalidated: 'sleep 到期安排已失效',
      task_conflict: '节点或执行条件已变化，消息没有执行',
      server_restarted: '服务重启，这一轮没有重放',
    } as Record<string, string>,
    noCode: '没有记录原因',
    note: (failed: number, n: number, text: string) => `失败 ${grouped(failed)} 次里有 ${grouped(n)} 次是${text}。`,
    none: '这段时间的回复都完成了。',
  },

  more: '更多 · 排查时再看',

  health: {
    title: 'Agent 体检',
    label: '每个 Agent 的体检指标',
    columns: {
      name: 'Agent',
      runs: '回复',
      completion: '完成率',
      waitP90: '等待 p90',
      durationP50: '回合时长 p50',
      wakes: '唤醒',
      wakeTokens: '唤醒消耗',
      context: '平均上下文',
      compactions: '压缩',
      tokens: 'token',
      cache: '缓存命中',
    },
    manualOnly: '仅手动',
    partlyManualOnly: '部分仅手动',
    none: '这段时间没有 Agent 在工作。',
  },

  tools: {
    title: '工具调用',
    unit: '次数 · 失败率',
    failureRate: (name: string, rate: string) => `${name} 失败率 ${rate}`,
    note: (avg: number, max: number) => `平均每回合 ${oneDecimal(avg)} 次调用，最多的一回合 ${grouped(max)} 次。`,
    none: '这段时间没有工具调用。',
  },

  modelCost: {
    title: '模型与花费',
  },

  process: {
    title: '进程与重试',
    retries: '模型重试',
    piExits: '进程异常退出',
    piExitsNote: '含打断超时被强制停止',
    coldStarts: '冷启动',
    coldStartAvg: (seconds: string) => `平均 ${seconds}`,
    coldStartSeconds: (ms: number) => `${oneDecimal(ms / 1000)} 秒`,
    byModel: 'token 按模型',
    share: (family: string, share: string) => `${family} ${share}`,
    others: (shares: string[]) => shares.join('，'),
    families: { claude: 'Claude', gpt: 'GPT', other: '其他' },
    cost: '估算花费',
    costNote: '按 API 单价折算，仅供参考',
    unpriced: (models: string[]) => `未计入没有单价的模型：${models.map((m) => m || '未知模型').join('、')}`,
    noPrice: '没有可估算的模型',
  },

  busy: {
    title: '一天里有多忙',
    unit: '同时在回复的 Agent 数',
    series: '平均同时回复',
    peak: (hour: number, value: string) => `${hour} 点 · ${value}`,
    value: (value: number) => oneDecimal(value),
    label: (peak: string | null) => `按小时的平均并发回复数${peak ? `，${peak} 最高` : ''}`,
  },

  quotas: {
    title: '本机 CLI 套餐剩余',
    scopeNote: '本机登录状态，不随上方项目和时间变化',
    refresh: '刷新',
    refreshing: '正在读取…',
    reading: '正在读取…',
    empty: '本机未检测到支持查看套餐剩余的 CLI。',
    week: (pct: number) => `本周剩 ${pct}%`,
    fiveHours: (pct: number) => `5 小时剩 ${pct}%`,
    month: (pct: number) => `本月剩 ${pct}%`,
    other: (pct: number) => `剩 ${pct}%`,
    low: '偏低',
    depleted: '用完',
    more: (cli: string) => `${cli} 的其它额度`,
    allModels: '所有模型',
    periods: { five_hours: '5 小时', week: '本周', month: '本月', other: '其它额度' },
    foldedName: (scope: string, period: string) => `${scope} ${period}`,
    foldedLow: (name: string, pct: number) => `${name} 偏低 ${pct}%`,
    foldedDepleted: (name: string) => `${name} 用完`,
    justNow: '刚刚读取',
    minutesAgo: (n: number) => `${n} 分钟前读取`,
    hoursAgo: (n: number) => `${n} 小时前读取`,
    ageJustNow: '刚刚',
    ageMinutes: (n: number) => `${n} 分钟前`,
    ageHours: (n: number) => `${n} 小时前`,
    resetsTime: (time: string) => `${time} 重置`,
    resetsDate: (time: string) => `${formatMonthDayClock(time)} 重置`,
    resetsDayTime: (day: string, time: string) => `${day} ${time} 重置`,
    weekdays: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as readonly string[],
    readFailedStale: (age: string) => `本次读取失败，以下为旧结果（${age}）`,
    reasons: {
      logged_out: '本机未登录，在终端登录后可查看。',
      login_unknown: '无法确认本机登录状态，暂不读取。',
      no_plan: '当前登录方式没有按周期计算的套餐额度。',
      version_unsupported: '本机版本太旧，不支持查看套餐剩余。',
      read_failed: '本次读取失败，稍后点刷新重试。',
    },
  },
} as const
