import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { SquarePenIcon } from 'lucide-react'
import { useNavigate } from 'react-router'
import { stopAgentRun, useAgentQueue } from '@/api/agent-queue'
import { isCommandResult, useAgentStatus, useContextInfo, useMessages, useModels, useRunTimeline, useSendMessage } from '@/api/queries'
import { ErrorAlert } from '@/components/ErrorAlert'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { isNotFound } from '@/lib/errors'
import { agentPath } from '@/lib/scope'
import { cn } from '@/lib/utils'
import { useAgentContext } from '@/features/agents/agent-context'
import { useFilePanel } from '@/features/file-panel/panel-context'
import { usePageCovered } from '@/features/file-panel/panel-view'
import { useScope } from '@/features/projects/scope-context'
import { useChatLocation } from './chat-location'
import { CompactionNote } from './CompactionNote'
import { Composer, type ComposerHandle } from './Composer'
import { isBusy } from './live-state'
import { DEFAULT_IMAGE_PREVIEW_MAX_BYTES } from './local-images'
import { useAgentReplyFolder } from './use-reply-folder'
import { MessageList, type LocateRequest } from './MessageList'
import { conflictNotice, useStopReply } from './queue-actions'
import { QueueList, QueueMessages } from './QueueList'
import { RunnerChip } from './RunnerChip'
import { runPhaseText } from './run-status-text'
import { runStartedAt } from './time'
import { buildTurns } from './turns'
import { useAgentLive } from './useAgentLive'
import { messageImageLimits } from '@/api/message-images'
import { newerSleep } from '@/features/sleep/projection'
import { useAgentConsoleMessages } from '@/api/console-inbox'
import { ConsoleMessage } from '@/features/console-inbox/ConsoleMessage'
import { CommandLine } from '@/features/plugins/ChatLines'
import { useRuntimeLookup } from '@/lib/runtime'
import { BackgroundTasksMark, RestartNotice, type BackgroundStopper } from './BackgroundTasks'
import { useAgentCallStats } from '@/api/call-stats'
import { useFastCommand } from './use-fast-command'
import { useCallFigures } from './useCallFigures'
import { ContextMeter } from './ContextMeter'
import { stopAllBackgroundTasks, stopBackgroundTask } from '@/api/background-tasks'
import { useApprovalAsk, useQuestionAskOnBox } from './waiting-ask'
import { ApprovalDock } from '@/features/permissions/ApprovalDock'
import { CreateAgentDialog } from '@/features/agents/CreateAgentDialog'
import { inMobileApp } from '@/features/mobile/mobile-app'
import { AgentMenu } from '@/features/phone/AgentMenu'
import { lastChat } from '@/features/phone/last-chat'
import { NewSessionSheet } from '@/features/phone/NewSessionSheet'
import { PhoneBar } from '@/features/phone/PhoneBar'
import { barButtonClass } from '@/features/phone/phone-shell'
import { usePhoneShell } from '@/lib/use-media-query'
import type { Schemas } from '@/api/client'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// The locating anchor #run-<run ID> in the address; null when there is no anchor.
function runFromHash(hash: string): string | null {
  return hash.startsWith('#run-') ? decodeURIComponent(hash.slice('#run-'.length)) : null
}

// Router state of the chat address. backgroundTask: sent by the running background tasks list with its link to a reply, the task the
// link is about. located: the address that replaced the anchor once the reply was located (the located view stays).
interface ChatLocationState {
  backgroundTask?: string
  located?: boolean
  focusMessage?: boolean
}
const chatState = (state: unknown): ChatLocationState => (typeof state === 'object' && state !== null ? state : {})
const LOCATED: ChatLocationState = { located: true }

// A reply to locate, from the address. around: the reply the conversation's page is centered on meanwhile. It is this reply, unless
// the link is about one of the reply's background tasks and the reply is already loaded: then the conversation stays as it is (the
// latest, or the page of an earlier locate).
interface Located {
  agentId: string
  key: string
  runId: string
  taskId: string | null
  around: string | null
}

export function ChatPage() {
  const { agent, reportLiveStatus } = useAgentContext()
  const scope = useScope()
  const location = useChatLocation()
  const navigate = useNavigate()
  const { live, recordSent, recordQueueAction } = useAgentLive(agent.id)
  const composer = useRef<ComposerHandle>(null)
  const stop = useStopReply((runId, actionId) => stopAgentRun(agent.id, runId, actionId), (error) => conflictNotice(error, 'stop'))
  // Locating a reply (from the overview, an approval or the background tasks list): when the address has #run-<run ID>, the first page
  // is centered on that reply. When it can't be found (it doesn't belong to this Agent, doesn't exist or is malformed), show a notice
  // and then the latest conversation. Once located, the anchor leaves the address (a reload shows the latest conversation) and the
  // located view stays until the person goes back to the latest or comes to the chat another way.
  const hashRun = runFromHash(location.hash)
  const [located, setLocated] = useState<Located | null>(() =>
    hashRun === null ? null : { agentId: agent.id, key: location.key, runId: hashRun, taskId: chatState(location.state).backgroundTask ?? null, around: hashRun },
  )
  const [seenLocation, setSeenLocation] = useState(location.key)
  const [missingRun, setMissingRun] = useState<string | null>(null)
  const current = located?.agentId === agent.id ? located : null
  const aroundRun = current?.around != null && current.around !== missingRun && UUID.test(current.around) ? current.around : null
  const messages = useMessages(agent.id, aroundRun)
  if (aroundRun !== null && messages.isError && isNotFound(messages.error)) setMissingRun(aroundRun)
  const notFound = current?.around != null && aroundRun === null
  const status = useAgentStatus(agent.id)
  const fast = useFastCommand(agent)
  const context = useContextInfo()
  const maxImageBytes = context.data?.limits.textEdit.maxBytes ?? DEFAULT_IMAGE_PREVIEW_MAX_BYTES
  const folderTabPath = agentPath(scope, agent.id, 'folder')
  // Stable reference so memo(Markdown) skips completed turns while a reply streams.
  const replyFolder = useAgentReplyFolder(agent.id, folderTabPath, maxImageBytes)
  // While locating, the history isn't loaded up to the latest yet, so new messages are only announced, not inserted into the
  // conversation flow.
  const atLatest = !messages.data?.pages[0]?.hasMoreAfter
  // The conversation flow and the queue list above the input box share the same conversation turns.
  const {
    turns,
    queued: queuedTurns,
    hiddenNew,
  } = useMemo(() => buildTurns(messages.data, live, atLatest), [messages.data, live, atLatest])
  // Without the located state, the address goes back to the latest conversation (see below).
  const backToLatest = () => void navigate(location.pathname, { replace: true })

  // A new address: an anchor is a reply to locate. It is located in the conversation as it is when it is about one of the reply's
  // background tasks and the reply is loaded. No anchor means the latest conversation, except the address that replaced the anchor.
  if (location.key !== seenLocation) {
    setSeenLocation(location.key)
    if (hashRun !== null) {
      const taskId = chatState(location.state).backgroundTask ?? null
      const inPlace = taskId !== null && turns.some((turn) => turn.run.id === hashRun)
      setLocated({ agentId: agent.id, key: location.key, runId: hashRun, taskId, around: inPlace ? aroundRun : hashRun })
    } else if (!chatState(location.state).located) {
      setLocated(null)
    }
  }
  const locate = useMemo<LocateRequest | null>(
    () => (current !== null && (current.around !== current.runId || current.runId === aroundRun) ? { key: current.key, runId: current.runId, taskId: current.taskId, openRecord: current.taskId === null } : null),
    [current, aroundRun],
  )
  // The reply was scrolled to: take the anchor out of the address it came with.
  const [locatedKey, setLocatedKey] = useState<string | null>(null)
  useEffect(() => {
    if (hashRun !== null && current !== null && locatedKey === current.key && location.key === current.key) {
      void navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: LOCATED })
    }
  }, [hashRun, current, locatedKey, location.key, location.pathname, location.search, navigate])
  // Someone comes to write to this Agent ("New" on the left side), and the cursor goes to the message box; or they come for one reply. A panel
  // that lies over the conversation is put away first.
  const covered = usePageCovered()
  const putAway = useFilePanel()?.putAway
  const focusMessage = chatState(location.state).focusMessage === true
  const wanted = focusMessage || hashRun !== null ? location.key : null
  const answered = useRef<string | null>(null)
  useEffect(() => {
    if (wanted === null || answered.current === wanted) return
    if (covered) {
      putAway?.()
      return
    }
    answered.current = wanted
    if (focusMessage) composer.current?.focus()
  }, [wanted, focusMessage, covered, putAway])
  // Turn numbering (contract MessagePage): how many turns come before the earliest loaded page (the last of pages); the turns are
  // numbered on from there. Unknown while the history hasn't been fetched yet.
  const turnsBefore = messages.data?.pages.at(-1)?.turnsBefore
  // Total turn count at the bottom of the ruler. When loaded up to the latest, use the number of loaded turns: newly sent messages and
  // newly arrived replies keep counting locally without waiting for a refetch.
  const turnsTotal =
    turnsBefore === undefined ? undefined : atLatest ? turnsBefore + turns.length : Math.max(...messages.data!.pages.map((page) => page.turnsTotal))

  // The located run isn't in the fetched page: it may be a manual compaction (/compact), which has no messages and is not a turn
  // (contract Anomaly.compaction).
  const locatedMissing = aroundRun !== null && messages.isSuccess && !turns.some((turn) => turn.run.id === aroundRun)
  const locatedRun = useRunTimeline(agent.id, aroundRun ?? '', locatedMissing, true)
  const compactionRun = locatedMissing && locatedRun.data?.run.compaction ? locatedRun.data.run : null

  // Messages and questions the Agent sent you are placed into the conversation by time; the ones you sent it show up as its platform
  // reminder line and aren't repeated.
  const consoleMessages = useAgentConsoleMessages(agent.id)
  // An approval question (kind permission) is the request card in the reply that asked, so it is not shown a second time here.
  const toYou = useMemo(() => (consoleMessages.data ?? []).filter((m) => m.from.kind === 'agent' && m.to.kind === 'console' && m.question?.kind !== 'permission'), [consoleMessages.data])
  const [replying, setReplying] = useState<{ agentId: string; messageId: string } | null>(null)
  const replyTarget = replying?.agentId === agent.id ? toYou.find((m) => m.id === replying.messageId && m.question?.state === 'open') : undefined
  // Slash (/) commands claimed by the platform or a plugin are placed by time only in the conversation as opened this time
  // (the server keeps no command messages), and are cleared when switching Agents.
  const [commands, setCommands] = useState<{ agentId: string; id: number; at: string; command: string; result: Schemas['ConsoleCommandResult']; copyFailed: boolean }[]>([])
  const synced = live.snapshots > 0
  // Requests waiting for an approval: the first is docked with the message box, the others follow; the replies that asked point to them.
  const permissionRequests = (synced ? live.permissionRequests : (status.data?.permissionRequests ?? [])).filter((request) => request.taskId === null)
  const asks = permissionRequests.length > 0
  // The newest question still open is docked with the message box unless an approval is; the conversation then only points to it.
  const phone = usePhoneShell()
  const openQuestion = toYou.findLast((message) => message.question?.state === 'open')
  const boxQuestion = !phone && permissionRequests.length === 0 ? openQuestion : undefined
  const approvalAsk = useApprovalAsk(permissionRequests, agent.name, !!phone)
  const questionAsk = useQuestionAskOnBox(boxQuestion, agent.name, replyFolder)
  const inserts = [
    ...(compactionRun ? [{ key: `compaction:${compactionRun.id}`, at: runStartedAt(compactionRun), node: <CompactionNote agentId={agent.id} run={compactionRun} /> }] : []),
    ...toYou.map((message) => ({
      key: `console:${message.id}`,
      at: message.createdAt,
      node: <ConsoleMessage message={message} agent={agent} folder={replyFolder} docked={message.id === boxQuestion?.id} onReply={(m) => setReplying({ agentId: agent.id, messageId: m.id })} />,
    })),
    ...commands
      .filter((item) => item.agentId === agent.id)
      .map((item) => ({ key: `command:${item.id}`, at: item.at, node: <CommandLine command={item.command} result={item.result} at={item.at} copyFailed={item.copyFailed} onResume={(sessionId) => composer.current?.resume(sessionId)} /> })),
  ]

  // Before a snapshot arrives, busy/idle comes from the status API and the Agent details.
  const busy = synced ? isBusy(live) : (status.data?.busy ?? agent.busy)
  // Per-item queue list: before a snapshot arrives it comes from the queue API; after that, snapshots and queue.updated are authoritative.
  const initialQueue = useAgentQueue(agent.id, !synced)
  const queueItems = synced ? live.queueItems : initialQueue.data?.agentId === agent.id ? initialQueue.data.items : []
  const currentRunId = synced ? live.current?.run.id : status.data?.currentRun?.id
  // The model the Agent runs takes no images (a local ACP command's default model, a text-only model): the message box takes none.
  const runModel = useModels(agent.model.provider).data?.models.find((model) => model.id === agent.model.modelId)
  const imagesRefused = runModel !== undefined && !runModel.input.includes('image')
  const phase = live.current ? runPhaseText(live.current.run) : null
  const runtimes = useRuntimeLookup()
  const runningTasks = synced ? live.backgroundTasks : (status.data?.backgroundTasks ?? [])
  const running = runningTasks.length
  const restartNotice = running > 0 && status.data?.restartOnNextMessage ? <RestartNotice runtimeName={runtimes.name(runningTasks[0]?.runtime ?? agent.runtime)} count={running} /> : null
  const replyRuntime = (synced ? live.current?.run : status.data?.currentRun)?.selection?.runtime ?? agent.runtime
  const stopAlso = runtimes.get(replyRuntime)?.capabilities.stopEndsBackgroundTasks ? running : 0
  const sleep = newerSleep(live, status.data ?? { sleep: null, sleepRevision: 0 }).sleep

  // The numbers of the loaded replies that started a running background task, so the list under the message box can name them.
  const numbered =
    turnsBefore === undefined
      ? ''
      : turns.flatMap((turn, index) => (runningTasks.some((task) => task.runId === turn.run.id) ? [`${turn.run.id}=${turnsBefore + index + 1}`] : [])).join(',')
  const replyNumbers = useMemo(() => Object.fromEntries(numbered ? numbered.split(',').map((pair) => { const [runId, number] = pair.split('='); return [runId, Number(number)] }) : []), [numbered])
  // The reply that started a task: located in the conversation, named by its number when it is loaded, otherwise by its time.
  const backgroundOrigin = (task: Schemas['BackgroundTask']) => {
    const number = replyNumbers[task.runId]
    const state: ChatLocationState = { backgroundTask: task.id }
    return { to: `${location.pathname}#run-${encodeURIComponent(task.runId)}`, state, label: number ? t.background.fromReply(number) : t.background.fromReplyAt(t.chat.time(task.startedAt)) }
  }
  const background = <BackgroundTasksMark tasks={runningTasks} stopper={backgroundStopper(agent.id)} origin={backgroundOrigin} />
  // The figures of the reply's model calls for the context ring: the reply going on is live while its calls come in.
  const callStats = useAgentCallStats(agent.id)
  const callsLive = busy && currentRunId != null && callStats.data?.runId === currentRunId
  const figures = useCallFigures(callStats.data, !callsLive)

  // Once a snapshot has arrived, hand the live status to the header sticker; clear it when leaving the chat page so the header goes back
  // to the polled status.
  useEffect(() => {
    if (synced) reportLiveStatus({ busy, phase, asks, sleep })
  }, [synced, busy, phase, asks, sleep, reportLiveStatus])
  useEffect(() => () => reportLiveStatus(null), [reportLiveStatus])

  const connection = live.connection === 'closed' ? 'reconnecting' : live.connection

  // The phone shell: the Agent's name and state in the top bar (its menu drops from there), ✎ for a new session, the waiting request
  // docked above the message box. Inside the phone app, this conversation is where the app opens next time.
  const menuId = useId()
  const [menuOpen, setMenuOpen] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const sendNew = useSendMessage(agent.id)
  useEffect(() => {
    if (inMobileApp()) lastChat.write(location.pathname)
  }, [location.pathname])
  const startNewSession = () => {
    if (sendNew.isPending) return
    sendNew.reset()
    sendNew
      .mutateAsync({ text: '/new' })
      .then((result) => {
        if (isCommandResult(result)) setCommands((current) => [...current, { agentId: agent.id, id: current.length + 1, at: new Date().toISOString(), command: '/new', result, copyFailed: false }])
        setNewOpen(false)
      })
      .catch(() => {
        // The sheet shows the error from the mutation.
      })
  }
  const sleepingUntil = !busy && sleep?.state === 'sleeping' && sleep.wakeAt ? sleep.wakeAt : null
  const phoneStatus =
    permissionRequests.length > 0 ? (
      <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-ink">
        <span aria-hidden="true" className="size-[7px] rounded-full bg-attention [box-shadow:0_0_0_1.5px_var(--attention-ring)]" />
        {permissionRequests[0].kind === 'question' ? t.permissions.question.label : t.permissions.request.label}
      </span>
    ) : busy ? (
      <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-busy-text">
        <span aria-hidden="true" className="size-[7px] rounded-full bg-status-busy" />
        {t.shell.chips.busy}
      </span>
    ) : sleepingUntil ? (
      <span className="truncate">{t.sleep.until(sleepingUntil)}</span>
    ) : (
      <span className="inline-flex shrink-0 items-center gap-1">
        <span aria-hidden="true" className="size-[7px] rounded-full bg-green" />
        {t.agents.idle}
      </span>
    )
  const phoneParts = phone && (
    <>
      <PhoneBar
        priority={2}
        title={agent.name}
        titleLabel={t.shell.phone.agent.menuLabel(agent.name)}
        subtitle={
          <>
            <span className="min-w-0 truncate">{scope.kind === 'project' ? scope.project.name : t.shell.groups.platformAgents}</span>
            <span aria-hidden="true">·</span>
            {phoneStatus}
          </>
        }
        onTitle={() => setMenuOpen(true)}
        titleOpen={menuOpen}
        titleControls={menuOpen ? menuId : undefined}
        right={
          <button type="button" aria-label={t.shell.phone.newChat.button} title={t.shell.phone.newChat.button} onClick={() => setNewOpen(true)} className={barButtonClass}>
            <SquarePenIcon aria-hidden="true" className="size-[21px]" strokeWidth={2} />
          </button>
        }
      />
      <AgentMenu
        id={menuId}
        agent={agent}
        scope={scope}
        open={menuOpen}
        onOpenChange={setMenuOpen}
        runner={<RunnerChip agent={agent} />}
        background={{ tasks: runningTasks, stopper: backgroundStopper(agent.id), origin: backgroundOrigin }}
        onNewSession={() => setNewOpen(true)}
      />
      <NewSessionSheet
        open={newOpen}
        onOpenChange={(open) => {
          setNewOpen(open)
          if (!open) sendNew.reset()
        }}
        agentName={agent.name}
        pending={sendNew.isPending}
        error={sendNew.error}
        onConfirm={startNewSession}
        onCreateAgent={() => {
          setNewOpen(false)
          setCreating(true)
        }}
      />
      {creating && <CreateAgentDialog scope={scope} onClose={() => setCreating(false)} />}
    </>
  )
  return (
    // The whole page sits in the sheet: above is the centered 960px message stream (with the floating PrecisionRuler overlay on the right),
    // below is the floating unified composer card.
    // On narrow screens (below nav: 901px) the conversation gets a fixed viewport height and scrolls with the whole page;
    // at nav: and wider it locks cleanly to the viewport height matching AppLayout's nav:h-screen.
    // In the phone shell the conversation takes all the room between the top bar and the message box.
    <div className="flex h-full min-h-0 flex-col phone:overflow-hidden nav:overflow-hidden">
      {phoneParts}
      <div className="flex h-[clamp(28rem,80dvh,48rem)] min-w-0 shrink-0 flex-col phone:h-auto phone:min-h-0 phone:flex-1 phone:shrink nav:h-auto nav:min-h-0 nav:flex-1 nav:shrink">
        {/* Notice bars sit above the message area, centered with the conversation column. */}
        <div className="mx-auto flex w-full max-w-[960px] shrink-0 flex-col px-4 sm:px-6 empty:hidden">
          {notFound && (
            <Alert variant="warning" className="mt-4">
              <AlertDescription>{t.timeline.locate.notFound}</AlertDescription>
            </Alert>
          )}
          {aroundRun !== null && (
            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-ticket border border-hairline bg-surface-subtle px-4 py-2 text-[14px] font-semibold">
              <span>{t.timeline.locate.viewing}</span>
              <span role="status" aria-live="polite">
                {hiddenNew > 0 && <Badge tone="busy">{t.timeline.locate.newMessages}</Badge>}
              </span>
              <Button size="xs" variant="ink" className="ml-auto" onClick={backToLatest}>
                {t.timeline.locate.backToLatest}
              </Button>
            </div>
          )}
        </div>
        <div className="flex min-h-0 flex-1 flex-col">
          {messages.isError && !(aroundRun !== null && isNotFound(messages.error)) ? (
            <ErrorAlert error={messages.error} className="mx-auto mt-6 w-full max-w-[960px] px-4 sm:px-6" />
          ) : (
            <MessageList
              // Locating mode and normal mode each have their own scroll state, which starts over when switching.
              key={`${agent.id}:${aroundRun ?? 'latest'}`}
              agent={agent}
              folder={replyFolder}
              turns={turns}
              hasQueued={queuedTurns.length > 0 || queueItems.length > 0}
              hasOlder={messages.hasNextPage}
              loadingOlder={messages.isFetchingNextPage}
              // While a full refetch is in progress (reconciliation requested by a snapshot, refresh on window focus), don't load earlier
              // messages, and don't cancel that refetch either.
              refreshing={messages.isRefetching}
              onLoadOlder={() => void messages.fetchNextPage({ cancelRefetch: false })}
              targetRunId={aroundRun}
              locate={locate}
              onLocated={setLocatedKey}
              inserts={inserts}
              permissionRequests={permissionRequests}
              turnsBefore={turnsBefore}
              turnsTotal={turnsTotal}
              hasNewer={messages.hasPreviousPage}
              loadingNewer={messages.isFetchingPreviousPage}
              onLoadNewer={() => void messages.fetchPreviousPage({ cancelRefetch: false })}
            />
          )}
        </div>
        <Composer
          ref={composer}
          agentId={agent.id}
          agentName={agent.name}
          busy={busy}
          disabled={false}
          maxMessageBytes={context.data?.limits.maxMessage}
          imageLimits={messageImageLimits(context.data?.limits)}
          imagesRefused={imagesRefused}
          onSent={recordSent}
          onCommand={(result, command, outcome) => setCommands((current) => [...current, { agentId: agent.id, id: current.length + 1, at: new Date().toISOString(), command, result, copyFailed: outcome?.copyFailed ?? false }])}
          fast={fast.command}
          reply={replyTarget && { message: replyTarget, name: agent.name, maxBytes: context.data?.limits.maxInboxMessage, onCancel: () => setReplying(null), onDone: () => setReplying(null) }}
          queue={
            <>
              <QueueMessages notice={stop.notice} error={stop.error} />
              <QueueList
                key={agent.id}
                agentId={agent.id}
                items={queueItems}
                queueSeq={live.queueSeq}
                collapsible
                onReceipt={recordQueueAction}
                onEdit={(text, images) => composer.current?.refill(text, images)}
              />
            </>
          }
          runner={phone ? undefined : <RunnerChip agent={agent} saved={fast.saved} />}
          background={phone ? undefined : background}
          contextMeter={<ContextMeter figures={figures} phone={phone} size={phone ? 40 : 28} />}
          phone={phone ? { folderPath: folderTabPath } : undefined}
          ask={approvalAsk ?? questionAsk}
          notice={
            <>
              {phone && permissionRequests.length > 0 && (approvalAsk ? <div data-approval-dock className="min-h-0">{approvalAsk.node}</div> : <ApprovalDock requests={permissionRequests} agentName={agent.name} />)}
              {restartNotice}
              {/* The phone's input box has no runner menus to show the new speed, so the line names it. */}
              {phone && fast.saved && fast.speed && (
                <p role="status" className="px-1.5 text-[12px] font-medium text-green-text">
                  {t.chat.commands.fast.saved(t.config.basic.serviceTier.levels[fast.speed])}
                </p>
              )}
            </>
          }
          stopAlso={stopAlso}
          stop={currentRunId ? stop.control(currentRunId, (receipt) => recordQueueAction(receipt, live.queueSeq)) : undefined}
          status={
            // Visually quiet (header status + composer placeholder + stop button already convey busy state); kept accessible via role="status".
            busy && (
              <span role="status" className="sr-only">
                {t.chat.busyBar(phase ?? t.chat.status.running)}
              </span>
            )
          }
          connection={
            // Surface only degraded connection states (connecting / reconnecting); omit permanent "Live" noise when healthy.
            connection !== 'open' ? (
              <span
                role="status"
                aria-live="polite"
                className={cn(
                  'inline-flex items-center gap-1.5 text-[11.5px] font-semibold',
                  connection === 'reconnecting' ? 'text-red-text' : 'text-ink-500',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn('size-1.5 shrink-0 rounded-full', connection === 'reconnecting' ? 'bg-red' : 'bg-ink-500')}
                />
                {t.chat.connection[connection]}
              </span>
            ) : undefined
          }
        />
      </div>
    </div>
  )
}

const backgroundStopper = (agentId: string): BackgroundStopper => ({
  stop: (taskId, actionId) => stopBackgroundTask(agentId, taskId, actionId),
  stopAll: (actionId) => stopAllBackgroundTasks(agentId, actionId),
})
