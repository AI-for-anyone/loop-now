import type { Messages } from '..'
import { plural } from '../format'
import { formatCompact, formatCount, formatMonthDayClock, formatPreciseClock, formatSlept, formatStepDuration } from './format'

const count = (n: number, one: string, other: string) => `${n} ${plural('en-US', n, { one, other })}`

function compactEnTokens(tokens: number): string {
  if (tokens < 1000) return `${formatCount(tokens)} ${plural('en-US', tokens, { one: 'token', other: 'tokens' })}`
  return `${formatCompact(tokens)} tokens`
}

export const timeline = {
  toggle: (duration: string, tokens: string) => `Run log · ${duration} · ${tokens} tokens`,
  // A turn whose runtime reported no usage (Run.usageReported false): its zeros mean "not known".
  toggleNoUsage: (duration: string) => `Run log · ${duration} · no usage data`,
  toggleRunning: (elapsed: string) => `Run log · ${elapsed} so far`,
  toggleParts: {
    tokens: (tokens: string) => `${tokens} tokens`,
    compactTokens: compactEnTokens,
    noUsage: 'no usage data',
    running: (elapsed: string) => `${elapsed} so far`,
  },
  title: 'Run log',
  total: (duration: string) => `Total ${duration}`,
  loading: 'Loading the run log…',
  // The second fold control, at the bottom of an open run log.
  hide: 'Hide run log',
  meta: {
    model: (provider: string, model: string) => `model=${provider} / ${model}`,
    noModel: 'No model calls',
    config: (version: number) => `Config v${version}`,
    whenBusy: {
      idle: 'Sent while idle',
      queue: 'whenBusy=queue (queued)',
      interrupt: 'whenBusy=interrupt (interrupt)',
    },
  },
  step: {
    queued: 'Queued',
    dispatched: 'Dispatched',
    waiting_slot: 'Waiting for a run slot',
    preparing: 'Preparing the environment',
    launching: (runtime: string) => `${runtime} start`,
    cli_install: (cli: string) => `Install ${cli}`,
    workspace_sync: 'Sync config and folders',
    process_started: (runtime: string) => `${runtime} start`,
    process_stopped: (runtime: string) => `${runtime} process stopped`,
    process_exited: (runtime: string) => `${runtime} process exited unexpectedly`,
    // A handover, by why it happened (ContextHandoff.reason).
    context_handoff: {
      runtime_changed: 'Conversation handed over',
      session_lost: 'Session not found; restarted with the conversation',
      task_start: 'Started with a selection of the regular conversation',
    },
    running: 'Started replying',
    tool: (name: string) => `Tool ${name}`,
    model_call: {
      assistant: 'Model call',
      tool: "The tool's own usage",
      compaction: 'Context compaction usage',
      cache_warm: 'Cache warm-up',
      other: 'Other usage',
    },
    model_retry_started: 'Model auto-retry',
    model_retry_ended: 'Auto-retry ended',
    compaction: 'Context compaction',
    abort_requested: 'Interrupt received',
    stop_requested: 'Stopped by a person',
    promoted: { interrupt: 'Promoted to interrupt', queue: 'Switched to queue' },
    message_cancelled: 'An Inbox message was cancelled',
    session_missing: 'Session not found',
    model_rate_limit: 'Subscription limit',
    background_task_started: 'Went on in the background',
    permission_request: (kind: string) => `Asked for approval to ${kind}`,
    background_task_ended: 'A background task ended',
    background_wait_timeout: (limitMs: number) => `While waiting on background commands, the runtime sent nothing for ${formatSlept(limitMs)}; the turn ended here`,
    ended: {
      completed: 'Completed',
      failed: 'Failed',
      user_interrupt: 'Interrupted',
      server_restart: 'Cut off by a server restart',
    },
  },
  detail: {
    idleDispatch: 'The Agent was idle, so this was dispatched right away.',
    queued: {
      queue: 'The Agent was busy; queued after the other normal messages.',
      interrupt: 'The Agent was busy; interrupts the current reply, ahead of normal queued messages.',
    },
    installOk: (version: string) => `Installed ${version}.`,
    installFailed: (version: string, error: string | null) => (error ? `Failed to install ${version}: ${error}` : `Failed to install ${version}.`),
    syncOk: (n: number) => (n > 0 ? `Synced ${count(n, 'folder source', 'folder sources')}.` : 'Config synced.'),
    syncFailed: (error: string | null) => (error ? `Sync failed: ${error}` : 'Sync failed.'),
    syncSource: {
      cloned: (path: string) => `${path}: cloned`,
      kept: (path: string) => `${path}: repository already exists, left as is`,
      files_synced: (path: string, written: number, deleted: number) => `${path}: files synced (${written} written, ${deleted} deleted)`,
      failed: (path: string, error: string | null) => (error ? `${path}: failed (${error})` : `${path}: failed`),
    },
    processStarted: (runtime: string, pid: number, reason: string) => `Started a new ${runtime} process, PID ${pid} (${reason}).`,
    piStartReason: { no_process: 'no live process', config_changed: 'restart after a config change', cli_updated: 'restart on the updated CLI' } as Record<string, string>,
    processReused: (runtime: string, pid: number) => `Reused the resident ${runtime} process, PID ${pid}.`,
    processStopped: (pid: number, reason: string, uptime: string) => `PID ${pid}, ${reason}, ran for ${uptime}.`,
    processExited: (pid: number, exit: string, uptime: string) => `PID ${pid}, ${exit}, ran for ${uptime}.`,
    // The selection of the saved conversation given to a new runtime: route, what went along, and its size against the budget (one token
    // per byte).
    handoff: (route: string, included: number, omitted: number, images: number, used: string, budget: string) =>
      [route, [`${included} ${included === 1 ? 'message' : 'messages'} went along`, omitted > 0 ? `${omitted} left out` : null, images > 0 ? `${images} ${images === 1 ? 'image' : 'images'} not carried` : null].filter(Boolean).join(', '), `${used} of a ${budget} budget`].join(' · '),
    rateLimit: {
      type: { five_hour: '5-hour limit', seven_day: '7-day limit', seven_day_opus: '7-day Opus limit', seven_day_sonnet: '7-day Sonnet limit', overage: 'Overage usage' } as Record<string, string>,
      status: { allowed: 'available', allowed_warning: 'running low', rejected: 'used up' } as Record<string, string>,
      resetsAt: (time: string) => `resets ${formatMonthDayClock(time)}`,
      empty: 'No limit details given',
    },
    modelCall: (model: string, input: string, output: string, cacheRead: string, cacheWrite: string) =>
      `${model} · Input ${input} · Output ${output} · Cache read ${cacheRead} · Cache write ${cacheWrite}`,
    retryStarted: (attempt: number, max: number, delay: string, error: string) => `Attempt ${attempt}/${max}, retrying in ${delay}: ${error}`,
    retryEnded: (success: boolean, attempt: number, error: string | null) =>
      success
        ? `Retry ${attempt} succeeded.`
        : error
          ? `Still failing after ${count(attempt, 'retry', 'retries')}: ${error}`
          : `Still failing after ${count(attempt, 'retry', 'retries')}.`,
    compaction: {
      succeeded: (before: string | null, after: string | null) =>
        before && after ? `Compacted: about ${before} → ${after} tokens.` : 'Compaction done.',
      failed: (error: string | null) => (error ? `Compaction failed: ${error}` : 'Compaction failed.'),
      aborted: 'Compaction aborted.',
    },
    toolRunning: 'Running',
    toolNoResult: 'No result',
    toolImages: 'Images of the tool call',
    toolImage: (index: number, width: number | null, height: number | null) => (width && height ? `Screenshot ${index} · ${width}×${height}` : `Screenshot ${index}`),
    commandUnavailable: 'Command not recorded',
    // The session's reference: a file for Pi and Claude Code, a thread for Codex.
    sessionFile: (file: string) => `Session: ${file}`,
    completed: 'The reply finished normally.',
  },
  field: {
    queued: 'queuedAt',
    dispatched: 'startedAt · status=starting',
    phase: (phase: string) => `phase=${phase}`,
    running: 'runningAt · status=running',
    tool: (state: string) => (state === 'succeeded' ? null : `state=${state}`),
    abort: 'abortRequestedAt · status=aborting',
    stop: 'abortRequestedAt · stop=true',
    promoted: (from: string, to: string) => `whenBusy=${from} → ${to}`,
    message: (messageId: string) => `messageId=${messageId}`,
    ended: (status: string) => `endedAt · status=${status}`,
  },
  usage: {
    title: 'Token usage',
    field: 'usage',
    calls: (n: number) => count(n, 'model call', 'model calls'),
    unreported: "The runtime didn't report token usage for this turn.",
  },
  result: {
    completed: 'Completed',
    failed: 'Failed',
    interrupted: 'Interrupted',
    stopped: 'Stopped',
    voided: 'Never ran',
    server_restart: 'Cut off by a server restart',
    errorField: (code: string, message: string | null) => (message ? `errorCode=${code} · errorMessage="${message}"` : `errorCode=${code}`),
    endReasonField: (reason: string) => `endReason=${reason}`,
    statusField: (status: string) => `status=${status}`,
  },
  duration: (ms: number) => formatStepDuration(ms),
  clock: (time: string) => formatPreciseClock(time),
  locate: {
    viewing: 'Viewing the located reply',
    newMessages: 'New messages',
    backToLatest: 'Back to latest',
    loadNewer: 'Load newer messages',
    loadingNewer: 'Loading newer messages…',
    notFound: "Couldn't find that reply; showing the latest conversation.",
    target: 'Located reply',
  },
} satisfies Messages['timeline']
