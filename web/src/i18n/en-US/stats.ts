import type { Messages } from '..'
import { plural } from '../format'
import { formatCompact, formatCount as grouped, formatMonthDayClock } from './format'

const oneDecimal = (value: number) => grouped(Math.round(value * 10) / 10)
const n = (count: number, one: string, other: string) => `${grouped(count)} ${plural('en-US', count, { one, other })}`
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export const stats = {
  title: 'Stats',
  tabs: {
    label: 'Stats sections',
    usage: 'Usage & Cost',
    reliability: 'Reliability & Speed',
    diagnostics: 'Diagnostics',
  },
  global: 'Global',
  platform: 'Platform',
  rangeLabel: 'Time range',
  ranges: { today: 'Today', week: 'Last 7 days', month: 'Last 30 days' },
  scopeLabel: 'Scope',
  allProjects: 'All projects',
  projectGroup: 'Projects',
  missingProject: (name: string) => `${name} (not found)`,
  today: 'Today',
  day: (month: number, date: number) => `${month}/${date}`,
  shortDay: (date: number) => String(date),
  hour: (hour: number) => `${hour}:00`,
  window: (from: string, to: string) => `${from} – ${to}`,
  empty: 'Nothing recorded in this period',
  none: '—',
  total: 'Total',

  // The charts count in “万” (wan, units of 10,000); English rewrites these as K and M. Below 1,000 the token count is written out as is.
  wan: (tokens: number) => (tokens < 1000 ? n(tokens, 'token', 'tokens') : formatCompact(tokens)),
  wanAxis: (wan: number) => formatCompact(Math.round(wan * 10) * 1000),
  number: (value: number) => grouped(value),
  count: (value: number) => grouped(value),
  items: (value: number) => grouped(value),
  percent: (rate: number) => `${oneDecimal(rate * 100)}%`,
  wholePercent: (rate: number) => `${Math.round(rate * 100)}%`,
  usd: (usd: number) => `$${usd < 10 ? usd.toFixed(2) : grouped(Math.round(usd))}`,
  seconds: (s: number) => (s < 60 ? `${grouped(Math.round(s))} s` : s < 3600 ? `${oneDecimal(s / 60)} min` : `${oneDecimal(s / 3600)} h`),
  clock: (s: number) => {
    const total = Math.round(s)
    if (total < 60) return `${total} s`
    if (total < 3600) return total % 60 ? `${Math.floor(total / 60)} min ${total % 60} s` : `${total / 60} min`
    const minutes = Math.round((total % 3600) / 60)
    return minutes ? `${Math.floor(total / 3600)} h ${minutes} min` : `${Math.floor(total / 3600)} h`
  },
  minutes: (s: number) => (s < 60 ? 'under 1 min' : s < 7200 ? `${Math.round(s / 60)} min` : `${oneDecimal(s / 3600)} h`),

  kpis: {
    label: 'Key metrics',
    unrequested: 'Spend nobody asked for',
    unrequestedDelta: (wakes: number, tokens: string) => `${n(wakes, 'scheduled wake', 'scheduled wakes')}, ${tokens}`,
    context: 'Avg context per reply',
    // manualOnly: how many of the Agents count manual compactions only (their CLI does not report its own ones).
    contextDelta: (compactions: number, top: { name: string; compactions: number } | null, manualOnly: 'none' | 'some' | 'all') => {
      const count = `${n(compactions, 'compaction', 'compactions')}${manualOnly === 'all' ? ' (manual only)' : manualOnly === 'some' ? ' (some manual only)' : ''}`
      return top ? `${count}, ${grouped(top.compactions)} by ${top.name}` : count
    },
    contextManualTitle: (all: boolean) =>
      all
        ? "These Agents' CLIs do not report the compactions they do by themselves; only manual /compact runs are counted."
        : "Some Agents' CLIs do not report the compactions they do by themselves; for those only manual /compact runs are counted.",
    wait: 'Time to first reply, p50',
    waitDelta: (p90: string) => `p90 ${p90}`,
    failures: 'Failed + interrupted',
    failuresDelta: (failed: number, interrupted: number) => `${grouped(failed)} failed, ${grouped(interrupted)} interrupted`,
    questions: 'Waiting for your answer',
    questionsDelta: (avg: string | null, pending: number) =>
      capitalize([avg && `you reply in ${avg} on average`, pending ? `${grouped(pending)} waiting now` : 'none waiting now'].filter(Boolean).join(', ')),
    tokens: 'Total tokens',
    tokensDelta: (cost: string | null, hit: string | null) =>
      capitalize([cost && `est. ${cost}`, hit && `${hit} cache hits`].filter(Boolean).join(', ')),
    tokensCostDelta: (cost: string | null) => (cost ? `Est. ${cost} at API list prices` : 'No priced models'),
    cacheHit: 'Cache hit rate',
    cacheHitDelta: (cached: string, input: string) => `${cached} cached of ${input} input`,
    completion: 'Completion rate',
    completionDelta: (runs: number) => n(runs, 'turn', 'turns'),
  },

  origins: {
    title: (hourly: boolean) => (hourly ? 'Hourly usage by trigger' : 'Daily usage by trigger'),
    unit: 'Tokens',
    console: 'Your messages',
    sleepWake: 'Scheduled wakes',
    agents: 'Agent-to-Agent / tasks',
    other: 'Other',
    label: (share: string | null) => `Stacked bars of token usage per period by trigger${share ? `; scheduled wakes are ${share}` : ''}`,
  },

  wakes: {
    title: 'Who burns tokens after waking',
    summary: (count: number, tokens: string) => `${n(count, 'scheduled wake', 'scheduled wakes')}, ${tokens} in total`,
    once: 'Woke only once',
    every: (interval: string) => `Wakes every ${interval}`,
    everyMinutes: (count: number) => `${count} min`,
    everyHours: (count: number) => `${count} h`,
    everyDays: (count: number) => (count === 1 ? 'day' : `${count} days`),
    row: (cadence: string, avg: string) => `${cadence}, ${avg} each time`,
    note: (name: string, avg: string, times: number | null) =>
      times ? `${name} spends ${avg} per wake on average, ${times}× other Agents.` : `${name} spends ${avg} per wake on average.`,
    prompt: 'View its prompt',
    none: 'No scheduled wakes in this period.',
  },

  context: {
    title: 'Context per reply',
    unit: 'Input sent with each model call, including cache reads and writes (tokens)',
    compactions: (count: number) => n(count, 'compaction', 'compactions'),
    manualCompactions: (count: number) => `${n(count, 'compaction', 'compactions')} (manual only)`,
    manualTitle: 'Its CLI does not report the compactions it does by itself, so only manual /compact runs are counted.',
    partlyManualCompactions: (count: number) => `${n(count, 'compaction', 'compactions')} (partly manual only)`,
    partlyManualTitle:
      'Some of its replies in this period ran on a CLI that does not report the compactions it does by itself; for those only manual /compact runs are counted.',
    noRepliesTitle: 'No replies in this period, only compactions.',
    reopen: 'New session due',
    reopenTitle: 'Average context above 120K tokens',
    note: 'Above 120K, consider having it start a new session. More compactions mean it forgets earlier context more often.',
    none: 'No model calls in this period.',
    notReported: 'Not reported',
    notReportedTitle: 'Its replies in this period did not say how many model calls they made, so there is no average per call.',
  },

  questions: {
    title: 'Waiting for your answer',
    unit: 'Questions Agents asked you',
    asked: (range: string) => `Asked · ${range}`,
    avg: 'Avg reply time',
    max: 'Longest wait',
    pending: 'Still waiting',
    longestWait: (time: string) => `Longest wait ${time}`,
    waited: (time: string) => `Waited ${time}`,
    noPending: 'No questions are waiting for you.',
  },

  wait: {
    title: 'Time to first reply',
    p50: 'Half within (p50)',
    p90: '90% within (p90)',
    p50Short: 'p50',
    p90Short: 'p90',
    note: 'A high p90 usually means queueing: the Agent was busy with something else while your message waited.',
    label: 'Wait from sending your message to the Agent starting its reply, p50 and p90 lines',
    none: "You didn't send any messages in this period.",
  },

  outcomes: {
    title: 'Reply outcomes',
    unit: (hourly: boolean) => (hourly ? 'Turns per hour' : 'Turns per day'),
    completed: 'Completed',
    interrupted: 'Interrupted / stopped',
    failed: 'Failed',
    note: (range: string, runs: number, rate: string | null) => `${range}: ${n(runs, 'turn', 'turns')}${rate ? `, ${rate} completed` : ''}.`,
    label: (rate: string | null) => `Stacked bars of reply outcomes per period${rate ? `; ${rate} completed` : ''}`,
  },

  reasons: {
    title: "Why replies didn't finish",
    total: (count: number) => `${grouped(count)} total`,
    kinds: { interrupted: 'Interrupted', stopped: 'Stopped', failed: 'Failed' },
    codes: {
      user_interrupt: 'You sent an interrupt',
      user_stopped: 'You pressed Stop',
      server_restart: 'Server restarted mid-reply',
      abort_timeout: 'Killed after the interrupt timed out',
      credential_unavailable: 'Credential unavailable',
      cli_install_failed: 'CLI install failed',
      workspace_sync_failed: 'Workspace sync failed',
      session_missing: 'Session not found',
      pi_start_failed: 'Pi failed to start',
      pi_exited: 'Pi process exited unexpectedly',
      pi_error: 'The model service kept failing after retries',
      internal_error: 'Internal server error',
      plugin_blocked: 'A plugin blocked this turn',
      image_unsupported: "The model doesn't support images",
      runtime_unavailable: "A runtime can't be used on this computer",
      runtime_login_required: "A runtime isn't logged in, or its login has expired",
      runtime_start_failed: "A runtime couldn't start",
      runtime_exited: 'A runtime exited unexpectedly',
      runtime_error: 'A runtime reported an error',
      model_not_listed: "A runtime's model list didn't have the Agent's model",
      sleep_superseded: 'Scheduled wake taken over by new work',
      sleep_invalidated: 'Scheduled wake no longer valid',
      task_conflict: "The node or its conditions changed, so the message didn't run",
      server_restarted: "Server restarted; the turn wasn't replayed",
    } as Record<string, string>,
    noCode: 'No reason recorded',
    note: (failed: number, count: number, text: string) => `${grouped(count)} of ${n(failed, 'failure', 'failures')}: ${text}.`,
    none: 'Every reply in this period completed.',
  },

  more: 'More · for troubleshooting',

  health: {
    title: 'Agent health',
    label: 'Health metrics per Agent',
    columns: {
      name: 'Agent',
      runs: 'Replies',
      completion: 'Completed',
      waitP90: 'Wait p90',
      durationP50: 'Turn p50',
      wakes: 'Wakes',
      wakeTokens: 'Wake spend',
      context: 'Avg context',
      compactions: 'Compactions',
      tokens: 'Tokens',
      cache: 'Cache hits',
    },
    manualOnly: 'manual only',
    partlyManualOnly: 'partly manual only',
    none: 'No Agents worked in this period.',
  },

  tools: {
    title: 'Tool calls',
    unit: 'Calls · failure rate',
    failureRate: (name: string, rate: string) => `${name} failure rate ${rate}`,
    note: (avg: number, max: number) => `${oneDecimal(avg)} calls per turn on average; the busiest turn made ${grouped(max)}.`,
    none: 'No tool calls in this period.',
  },

  modelCost: {
    title: 'Models & cost',
  },

  process: {
    title: 'Process & retries',
    retries: 'Model retries',
    piExits: 'Process crashes',
    piExitsNote: 'Includes forced stops after an interrupt timed out',
    coldStarts: 'Cold starts',
    coldStartAvg: (seconds: string) => `avg ${seconds}`,
    coldStartSeconds: (ms: number) => `${oneDecimal(ms / 1000)} s`,
    byModel: 'Tokens by model',
    share: (family: string, share: string) => `${family} ${share}`,
    others: (shares: string[]) => shares.join(', '),
    families: { claude: 'Claude', gpt: 'GPT', other: 'Other' },
    cost: 'Estimated cost',
    costNote: 'At API list prices; for reference only',
    unpriced: (models: string[]) => `Excludes models without a price: ${models.map((m) => m || 'unknown model').join(', ')}`,
    noPrice: 'No models to estimate',
  },

  busy: {
    title: 'How busy the day gets',
    unit: 'Agents replying at once',
    series: 'Avg concurrent replies',
    peak: (hour: number, value: string) => `${hour}:00 · ${value}`,
    value: (value: number) => oneDecimal(value),
    label: (peak: string | null) => `Average concurrent replies by hour${peak ? `; peak at ${peak}` : ''}`,
  },

  quotas: {
    title: 'Local CLI plan left',
    scopeNote: 'Logins on this computer; unaffected by project or period',
    refresh: 'Refresh',
    refreshing: 'Reading…',
    reading: 'Reading…',
    empty: 'No CLI that reports plan limits is installed on this computer.',
    week: (pct: number) => `${pct}% left this week`,
    fiveHours: (pct: number) => `${pct}% left (5h)`,
    month: (pct: number) => `${pct}% left this month`,
    other: (pct: number) => `${pct}% left`,
    low: 'Low',
    depleted: 'None left',
    more: (cli: string) => `Other limits of ${cli}`,
    allModels: 'All models',
    periods: { five_hours: '5-hour limit', week: 'weekly limit', month: 'monthly limit', other: 'another limit' },
    foldedName: (scope: string, period: string) => `${scope}, ${period}`,
    foldedLow: (name: string, pct: number) => `${name} low: ${pct}%`,
    foldedDepleted: (name: string) => `${name}: none left`,
    justNow: 'Read just now',
    minutesAgo: (n: number) => `Read ${n}m ago`,
    hoursAgo: (n: number) => `Read ${n}h ago`,
    ageJustNow: 'just now',
    ageMinutes: (n: number) => `${n}m ago`,
    ageHours: (n: number) => `${n}h ago`,
    resetsTime: (time: string) => `Resets ${time}`,
    resetsDate: (time: string) => `Resets ${formatMonthDayClock(time)}`,
    resetsDayTime: (day: string, time: string) => `Resets ${day} ${time}`,
    weekdays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as readonly string[],
    readFailedStale: (age: string) => `Refresh failed; showing figures from ${age}`,
    reasons: {
      logged_out: 'Not signed in on this computer; sign in from a terminal to check.',
      login_unknown: 'Sign-in status on this computer is unknown, so it was not checked.',
      no_plan: 'This sign-in has no periodic plan limits.',
      version_unsupported: 'The installed version is too old to report plan limits.',
      read_failed: 'Could not read right now; click Refresh to try again.',
    },
  },
} satisfies Messages['stats']
