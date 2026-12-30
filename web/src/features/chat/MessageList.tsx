import { ArrowDownIcon, HistoryIcon, ScissorsIcon, ZapIcon } from 'lucide-react'
import { CutLine } from '@/components/CutLine'
import { MessageImages } from '@/features/images/MessageImages'
import { UserChatBubble, AgentChatReply } from './ChatBubble'
import { CLIUpdateStamp, SleepWakeStamp } from './PlatformStamp'
import { Fragment, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Schemas } from '@/api/client'
import { Button } from '@/components/ui/button'
import { config } from '@/config'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { handoffBefore, modelChangeBefore, type Turn } from './turns'
import { HandoffRow, ModelChangeLine } from './HandoffRow'
import type { ReplyFolderContext } from './local-images'
import { Cursor, Markdown } from './Markdown'
import { RunRecord } from './RunRecord'
import { ManageRecord } from '@/features/permissions/ManageRequestCard'
import { ApprovalPointer } from '@/features/permissions/ApprovalDock'
import { FailureNote, RunStatusBadge, ToolList } from './RunStatus'
import { unfinishedTool } from './tool-state'
import { runStartedAt } from './time'
import { InboxReminder } from './InboxReminder'
import { BackgroundFollowUpLine } from './BackgroundFollowUp'
import { BackgroundToolChips } from './BackgroundToolChip'
import { stopBackgroundTask } from '@/api/background-tasks'
import { useRuntimeLookup } from '@/lib/runtime'
import { MessageRuler } from './MessageRuler'
import { turnPreview, useVisibleTurns } from './ruler'
import { heldAt, readingPlace, scrollTopOf, type HeldElement, type ReadingPlace } from './reading-place'
import { getChatScrollTop, setChatScrollTop } from './draft-store'
import { useMarkSeen } from './use-mark-seen'
import { FoldToggleContext } from './long-message-fold'
import { LocatedTaskContext } from './tool-list-context'
import { readFirstRunDone } from '@/features/onboarding/done-marker'
import { NextSteps } from '@/features/onboarding/NextSteps'

function UserBubble({ message, run }: { message: Schemas['Message']; run: Schemas['Run'] }) {
  return <UserChatBubble foldKey={message.id} images={<MessageImages images={message.images} />} text={message.text} time={t.chat.time(message.createdAt)} interrupted={run.whenBusy === 'interrupt'} wakeSleepId={run.wakeSleepId} />
}
// A turn the platform started (an Inbox message, a sleep that ended): a stamp between the turns, never in the reply's place.
// slept: how long the sleep lasted, when the turn before it is the one that went to sleep.
function PlatformReminder({ agent, message, run, slept }: { agent: Pick<Schemas['Agent'], 'id' | 'name'>; message: Schemas['Message']; run: Schemas['Run']; slept?: number }) {
  if (message.origin === 'inbox_reminder') return <InboxReminder agentId={agent.id} agentName={agent.name} messageId={run.triggerInboxMessageId ?? message.run?.triggerInboxMessageId} stampId={message.id} at={message.createdAt} wakeSleepId={run.wakeSleepId ?? message.run?.wakeSleepId} />
  return <SleepWakeStamp text={message.text} at={message.createdAt} agentName={agent.name} sleepId={run.wakeSleepId ?? message.run?.wakeSleepId} slept={slept} />
}
// Tool names for the tasks that triggered a follow-up reply, from the earlier turns currently loaded in the conversation
// (each task names the run and tool call that started it). When that turn is not loaded, the chip falls back to the task's kind.
function followUpToolNames(tasks: Schemas['BackgroundTask'][], turns: Turn[]): ReadonlyMap<string, string> {
  const names = new Map<string, string>()
  const byRun = new Map(turns.map((turn) => [turn.run.id, turn.run.tools]))
  for (const task of tasks) {
    if (!task.toolCallId) continue
    const own = byRun.get(task.runId)?.find((tool) => tool.toolCallId === task.toolCallId)
    const found = own ?? turns.flatMap((turn) => turn.run.tools).find((tool) => tool.toolCallId === task.toolCallId)
    if (found) names.set(task.toolCallId, found.toolName)
  }
  return names
}
// A reply the CLI wrote by itself after background work ended has no person's message above it: one line says which task it follows,
// named by the runtime that ran it, with compact chips for the ended tasks.
function BackgroundFollowUp({ message, run, agent, turns }: { message: Schemas['Message']; run: Schemas['Run']; agent: Partial<Pick<Schemas['Agent'], 'runtime'>>; turns: Turn[] }) {
  const runtimes = useRuntimeLookup()
  const tasks = run.triggerBackgroundTasks ?? message.run?.triggerBackgroundTasks ?? []
  const runtime = tasks[0]?.runtime ?? run.selection?.runtime ?? agent.runtime
  return <BackgroundFollowUpLine tasks={tasks} runtimeName={runtime ? runtimes.name(runtime) : ''} at={message.createdAt} toolNames={followUpToolNames(tasks, turns)} />
}
// A deadline wake follows straight on from the turn that went to sleep: sleep starts only once that turn
// completes, and any new work in between would have woken it early. So the gap between them is the sleep.
function sleptBefore(previous: Turn | undefined, turn: Turn) {
  if (turn.user?.origin !== 'sleep_wake' || !previous || previous.sessionEpoch !== turn.sessionEpoch || previous.run.status !== 'completed' || !previous.run.endedAt) return undefined
  const ms = Date.parse(turn.user.createdAt) - Date.parse(previous.run.endedAt)
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined
}

// Agent replies have no card: a top line with the avatar, name, time (the phase while in progress), outcome stamp and inline turn tag,
// the body directly below, and the run record last.
// A reply that didn't complete normally keeps the text it produced, shown in the secondary text color.
function ReplyBubble({
  turn,
  agent,
  openRecord,
  turnNumber,
  requests = [],
  folder,
}: {
  turn: Turn
  agent: Pick<Schemas['Agent'], 'id' | 'name'> & Partial<Pick<Schemas['Agent'], 'runtime'>>
  // The run record starts open: this reply was located from the overview or an approval.
  openRecord: boolean
  turnNumber: number | null
  // Waiting requests are docked with the message box: the reply only points to them.
  requests?: Schemas['PermissionRequest'][]
  folder?: ReplyFolderContext
}) {
  const { run, reply } = turn
  const ended = run.status === 'completed' || run.status === 'failed' || run.status === 'interrupted'
  const streaming = reply?.live === true && run.status === 'running'
  // /pi: an extension command handled directly by Pi and never passed to the model: the turn ends normally with no assistant reply.
  // The command's output is the messages the extension sent via notify, shown in order where the reply would be; only when there
  // are no messages (including old runs that finished before the upgrade) is a single line "Command ran; no reply" shown.
  const command = run.piCommand?.handled === true && run.status === 'completed' && (!reply || reply.text === '') ? run.piCommand : null
  const backgroundTools = new Set((run.backgroundTasks ?? []).flatMap((task) => (task.toolCallId ? [task.toolCallId] : [])))
  const toolNames = new Map(run.tools.map((tool) => [tool.toolCallId, tool.toolName]))
  // The Guide's last reply of the first run ends with a line for the console: the page and the next steps go under the reply instead.
  const firstRun = reply ? readFirstRunDone(reply.text, streaming) : null
  return (
    <AgentChatReply
      agent={agent}
      mood={ended ? 'idle' : requests.length > 0 ? 'wait' : 'busy'}
      turnNumber={turnNumber}
      showTurnNumber
      metadata={<>{ended && <span>{t.chat.time(run.endedAt ?? runStartedAt(run))}</span>}<RunStatusBadge run={run} /></>}
    >
      <FailureNote run={run} runtime={agent.runtime} />
      {reply && firstRun && reply.text !== '' ? (
        <div className={cn('max-w-none', ended && run.status !== 'completed' && 'text-ink-500')}>
          <Markdown text={firstRun.text} cursor={streaming} folder={folder} />
          {firstRun.done && <NextSteps done={firstRun.done} replyId={run.id} model={run.selection && { provider: run.selection.provider, modelId: run.selection.modelId }} />}
        </div>
      ) : command ? (
        (command.notices ?? []).length > 0 ? (
          <PiCommandNotices notices={command.notices} truncated={command.truncated} />
        ) : (
          <p data-pi-command-handled className="text-[14px] text-ink-500">{t.chat.piCommandHandled}</p>
        )
      ) : (
        streaming && (
          <p>
            <Cursor />
          </p>
        )
      )}
      {/* Tools that went on in the background join the tool line with their details and stop actions behind a click. */}
      <ToolList
        tools={run.tools}
        unfinished={unfinishedTool(run)}
        exclude={backgroundTools}
        after={
          run.backgroundTasks?.length ? (
            <BackgroundToolChips
              tasks={run.backgroundTasks}
              toolNames={toolNames}
              onStop={(taskId, actionId) => stopBackgroundTask(agent.id, taskId, actionId)}
            />
          ) : undefined
        }
      />
      {/* What an Agent changed in projects and Agents (or was refused): one line each, after it was answered. */}
      {run.manageRequests
        ?.filter((answered) => !requests.some((pending) => pending.id === answered.id))
        .map((answered) => <ManageRecord key={answered.id} request={answered} />)}
      {/* What the reply waits for a person to approve, where it asked. */}
      {requests.length > 0 && <ApprovalPointer question={requests[0].kind === 'question'} />}
      {/* An imported turn is a copy of the terminal conversation: it has no record of its own. */}
      {!imported(turn) && <RunRecord agentId={agent.id} run={run} defaultOpen={openRecord || config.runRecordExpanded} />}
    </AgentChatReply>
  )
}

type Notice = NonNullable<Schemas['Run']['piCommand']>['notices'][number]
const noticeTone: Record<Notice['level'], string> = {
  info: 'bg-surface-subtle text-ink',
  warning: 'bg-tint-yellow text-ink',
  error: 'bg-tint-red text-red-text',
}

// Output of an extension command: one block of plain text per notify, monospaced, keeping line breaks and spaces (the output often
// aligns with indentation); warnings and errors get their own background color and spell out the level, not relying on color alone.
function PiCommandNotices({ notices, truncated }: { notices: Notice[]; truncated: boolean }) {
  return (
    <div data-pi-command-notices className="grid min-w-0 gap-1.5">
      {notices.map((notice, index) => (
        <div key={index} className={cn('grid min-w-0 gap-0.5 rounded-input px-3 py-2', noticeTone[notice.level])}>
          {notice.level !== 'info' && <span className="text-[11.5px] font-semibold">{t.chat.noticeLevel[notice.level]}</span>}
          <pre className="m-0 min-w-0 font-mono text-[13px] leading-[1.6] whitespace-pre-wrap [overflow-wrap:anywhere]">{notice.message}</pre>
        </div>
      ))}
      {truncated && <p className="text-[12.5px] text-ink-500">{t.chat.piCommandTruncated}</p>}
    </div>
  )
}

// A turn copied from the conversation an Agent was imported from (origin imported).
const imported = (turn: Turn) => (turn.user?.origin ?? turn.origin) === 'imported'

// When the previous turn was interrupted and this turn is the message sent as the interrupt, draw a cut line between the two turns.
function interruptedBy(previous: Turn, turn: Turn) {
  return turn.run.whenBusy === 'interrupt' && previous.run.status === 'interrupted' && previous.run.endReason === 'user_interrupt'
}

// Dividers between turns: session switch, interrupt, runtime handoff, or model change; then, when the turn's CLI process was restarted on
// the CLI's new version, a platform stamp saying so.
function TurnChange({ previous, turn }: { previous: Turn | undefined; turn: Turn }) {
  const runtimes = useRuntimeLookup()
  const handoff = handoffBefore(previous, turn)
  const change = handoff ? null : modelChangeBefore(previous, turn)
  const selection = turn.run.selection
  const update = selection?.cliUpdate
  if (!handoff && !change && !update) return null
  return (
    <>
      {handoff ? <HandoffRow handoff={handoff} /> : change && <ModelChangeLine from={change.from} to={change.to} />}
      {selection && update && <CLIUpdateStamp runtimeName={runtimes.name(selection.runtime)} update={update} at={turn.run.runningAt ?? runStartedAt(turn.run)} />}
    </>
  )
}

// A located reply's tint lasts this long, unless the person scrolls or clicks away first; a located background task's mark is shorter.
const TINT_MS = 4000
const TASK_MARK_MS = 2000

// A reply to bring into view: from the overview, an approval, or the running background tasks list under the message box.
export interface LocateRequest {
  // Each request is handled once, when its reply is on the page.
  key: string
  runId: string
  // One of the reply's background tasks: its chip is scrolled to and marked instead of the whole reply being tinted.
  taskId: string | null
  // The reply's run record starts open (only for a reply that is not on the page yet).
  openRecord: boolean
}

// Focus is in a text field: the person is typing there, and it stays.
const typing = (el: Element | null) => el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'))

// Set the scroll position and record the actual result (the browser clamps the position to the scrollable range).
function scrollTo(el: HTMLElement, top: number, last: { current: number }) {
  el.scrollTop = top
  last.current = el.scrollTop
}

interface MessageListProps {
  // The current Agent, for the avatar and name above replies.
  agent: Pick<Schemas['Agent'], 'id' | 'name'> & Partial<Pick<Schemas['Agent'], 'runtime'>>
  // Folder context used to render local image paths inside this Agent's folder as thumbnails and Folder-tab links.
  folder?: ReplyFolderContext
  // Conversation turns that have started (see buildTurns). Queued messages show in the queue list above the input box, not here.
  turns: Turn[]
  // When there are queued messages, "No conversation yet" isn't shown even if the conversation flow is empty.
  hasQueued?: boolean
  hasOlder: boolean
  loadingOlder: boolean
  // A full refetch is in progress; earlier messages aren't loaded meanwhile.
  refreshing: boolean
  onLoadOlder: () => void
  // The page is centered on this reply (located from elsewhere): newer messages below it can be loaded downward, and the scroll
  // position isn't kept as the conversation's.
  targetRunId?: string | null
  // Brings a reply into view (see LocateRequest); onLocated gets its key once it was scrolled to.
  locate?: LocateRequest | null
  onLocated?: (key: string) => void
  hasNewer?: boolean
  loadingNewer?: boolean
  onLoadNewer?: () => void
  // Content that isn't part of a conversation turn and is placed into the conversation flow by time (messages and questions the
  // Agent sent you).
  inserts?: TimelineInsert[]
  // Permission requests waiting for an answer. They are docked with the message box; the reply that asked points to them.
  permissionRequests?: Schemas['PermissionRequest'][]
  // Turn numbering (contract MessagePage): how many turns come before the first loaded turn, taken from turnsBefore of the earliest
  // loaded page; numbering here continues from it.
  turnsBefore?: number
  // The total turn count at the bottom of the ruler, computed by the chat page; not passed when unknown.
  turnsTotal?: number
}

// Content placed into the conversation flow lines up directly with the centered conversation column.
function Insert({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 flex-col">{children}</div>
}

export interface TimelineInsert {
  key: string
  at: string
  node: ReactNode
}

const turnAt = (turn: Turn) => Date.parse(turn.user?.createdAt ?? turn.run.queuedAt ?? '')

function placeInserts(turns: Turn[], inserts: TimelineInsert[], hasOlder: boolean, hasNewer: boolean) {
  const last = turns.length ? turnAt(turns[turns.length - 1]) : -Infinity
  const placed = new Map<number, TimelineInsert[]>()
  for (const item of [...inserts].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const at = Date.parse(item.at)
    let index = -1
    for (let i = 0; i < turns.length && turnAt(turns[i]) <= at; i++) index = i
    if ((index === -1 && hasOlder) || (hasNewer && at > last)) continue
    placed.set(index, [...(placed.get(index) ?? []), item])
  }
  return placed
}

export function MessageList({
  agent,
  folder,
  turns,
  hasQueued = false,
  hasOlder,
  loadingOlder,
  refreshing,
  onLoadOlder,
  targetRunId = null,
  locate = null,
  onLocated,
  hasNewer = false,
  loadingNewer = false,
  onLoadNewer,
  inserts = [],
  turnsBefore,
  turnsTotal,
  permissionRequests = [],
}: MessageListProps) {
  const container = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const firstKey = turns[0]?.key
  const lastKey = turns.at(-1)?.key
  const lastText = turns.at(-1)?.reply?.text
  const wasLoadingOlder = useRef(false)
  const olderFrom = useRef<number | null>(null)
  const [initialScroll] = useState(() => (targetRunId === null ? getChatScrollTop(agent.id) : null))
  const [scrolledUp, setScrolledUp] = useState(initialScroll !== null)
  const pendingRestore = useRef<number | null>(initialScroll)
  const stickToBottom = useRef(targetRunId === null && initialScroll === null)
  // The key of the last locate request handled; the located reply's tint (on, then fading out) and the located background task.
  const located = useRef<string | null>(null)
  const [tint, setTint] = useState<{ runId: string; on: boolean } | null>(null)
  const [taskMark, setTaskMark] = useState<{ runId: string; taskId: string } | null>(null)
  const latestSig = lastKey === undefined ? '' : `${lastKey}:${lastText ?? ''}`
  const [seenLatest, setSeenLatest] = useState(latestSig)
  const [hasNewBelow, setHasNewBelow] = useState(false)
  if (latestSig !== seenLatest) {
    setSeenLatest(latestSig)
    if (seenLatest !== '' && scrolledUp) {
      setHasNewBelow(true)
    }
  }
  const lastScrollTop = useRef(0)
  const rulerJump = useRef<number | null>(null)
  // What the person is reading, what is held in its place since the width changed, how wide the conversation is, and the position set
  // to show the place again (see keepPlace).
  const place = useRef<ReadingPlace | null>(null)
  const held = useRef<HeldElement | null>(null)
  const shownWidth = useRef<number | null>(null)
  const keptTop = useRef<number | null>(null)
  const keptHeight = useRef(0)
  const visibleTurns = useVisibleTurns(container, content, turns.map((turn) => turn.run.id).join(','))

  // Keep the current position after loading earlier messages; when at the bottom, follow new content.
  useLayoutEffect(() => {
    const el = container.current
    if (!el) return
    if (pendingRestore.current !== null) {
      if (turns.length > 0) {
        scrollTo(el, pendingRestore.current, lastScrollTop)
        pendingRestore.current = null
      }
    } else if (olderFrom.current !== null && wasLoadingOlder.current && !loadingOlder) {
      scrollTo(el, el.scrollTop + el.scrollHeight - olderFrom.current, lastScrollTop)
      olderFrom.current = null
    } else if (stickToBottom.current) {
      scrollTo(el, el.scrollHeight, lastScrollTop)
    }
    wasLoadingOlder.current = loadingOlder
  }, [firstKey, lastKey, lastText, loadingOlder, turns.length])

  // Locating: when the reply first appears, scroll to it so it shows in the upper part of the conversation area, and tint it. When the
  // request names one of its background tasks, the task's chip is scrolled to the middle of the area, marked and focused instead.
  useLayoutEffect(() => {
    const el = container.current
    if (!el || !locate || located.current === locate.key) return
    const target = Array.from(el.querySelectorAll<HTMLElement>('[data-run-id]')).find((node) => node.dataset.runId === locate.runId)
    if (!target) return
    located.current = locate.key
    pendingRestore.current = null
    held.current = null
    const taskId = locate.taskId
    const chip = taskId === null ? undefined : Array.from(target.querySelectorAll<HTMLElement>('[data-background-tasks]')).find((node) => node.dataset.backgroundTasks!.split(' ').includes(taskId))
    const base = el.getBoundingClientRect().top - el.scrollTop
    if (chip && taskId !== null) {
      const rect = chip.getBoundingClientRect()
      scrollTo(el, rect.top - base + rect.height / 2 - el.clientHeight / 2, lastScrollTop)
      setTaskMark({ runId: locate.runId, taskId })
      if (!typing(document.activeElement)) chip.focus({ preventScroll: true })
    } else {
      scrollTo(el, target.getBoundingClientRect().top - base - 24, lastScrollTop)
      // A manual compaction's note is highlighted by itself.
      if (target.dataset.turn !== undefined) setTint({ runId: locate.runId, on: true })
    }
    // Located within the conversation as it is (not a page centered on the reply): it no longer follows the newest content, unless the
    // reply is at the bottom.
    if (locate.runId !== targetRunId) {
      stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 && !hasNewer
      setScrolledUp(!stickToBottom.current)
      if (targetRunId === null) setChatScrollTop(agent.id, stickToBottom.current ? null : el.scrollTop)
    }
    onLocated?.(locate.key)
  }, [locate, turns, inserts.length, targetRunId, hasNewer, agent.id, onLocated])

  // The tint fades after a few seconds, or as soon as the person scrolls the conversation or clicks outside the reply.
  const tinted = tint?.on === true ? tint.runId : null
  useEffect(() => {
    const el = container.current
    if (tinted === null || !el) return
    const fade = () => setTint((current) => (current ? { ...current, on: false } : current))
    const outside = (event: PointerEvent) => {
      const turn = Array.from(el.querySelectorAll<HTMLElement>('[data-run-id]')).find((node) => node.dataset.runId === tinted)
      if (!(event.target instanceof Node && turn?.contains(event.target))) fade()
    }
    const timer = setTimeout(fade, TINT_MS)
    el.addEventListener('wheel', fade, { passive: true })
    el.addEventListener('touchmove', fade, { passive: true })
    el.addEventListener('keydown', fade)
    document.addEventListener('pointerdown', outside)
    return () => {
      clearTimeout(timer)
      el.removeEventListener('wheel', fade)
      el.removeEventListener('touchmove', fade)
      el.removeEventListener('keydown', fade)
      document.removeEventListener('pointerdown', outside)
    }
  }, [tinted])

  useEffect(() => {
    if (!taskMark) return
    const timer = setTimeout(() => setTaskMark(null), TASK_MARK_MS)
    return () => clearTimeout(timer)
  }, [taskMark])

  // The conversation got narrower or wider: the person goes on reading the same text. The place is not taken anew from the result, so
  // opening and closing a page beside the conversation any number of times ends where it began. Until the person scrolls it is held
  // while the content settles: long messages fold only after they are measured at the new width. True when it set the position.
  const keepPlace = useCallback(() => {
    const el = container.current
    // Not shown at the moment: there is nothing to measure.
    if (!el || el.clientWidth === 0) return false
    if (el.clientWidth !== shownWidth.current) {
      held.current = shownWidth.current !== null && place.current ? heldAt(el, place.current) : null
      shownWidth.current = el.clientWidth
    }
    const top = stickToBottom.current || !held.current ? null : scrollTopOf(el, held.current)
    if (top === null) return false
    scrollTo(el, top, lastScrollTop)
    keptTop.current = lastScrollTop.current
    keptHeight.current = el.scrollHeight
    if (targetRunId === null) setChatScrollTop(agent.id, lastScrollTop.current)
    return true
  }, [agent.id, targetRunId])

  // The person's own hand on the conversation ends it, before the scroll event comes.
  useEffect(() => {
    const el = container.current
    if (!el) return
    const release = () => {
      held.current = null
    }
    const events = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const
    for (const name of events) el.addEventListener(name, release, { passive: true })
    return () => {
      for (const name of events) el.removeEventListener(name, release)
    }
  }, [])

  const onResize = useEffectEvent(() => {
    const el = container.current
    if (!el || keepPlace()) return
    if (stickToBottom.current) scrollTo(el, el.scrollHeight, lastScrollTop)
  })

  useEffect(() => {
    const el = container.current
    const inner = content.current
    if (!el || !inner || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => onResize())
    observer.observe(el)
    observer.observe(inner)
    return () => observer.disconnect()
  }, [])

  // A long message, or the message under a platform stamp, opened or closed. Opened, the person is reading it, or the browser's find is
  // about to scroll to a match in it: stop following the newest content, even when the browser's scroll anchoring kept the view at the
  // bottom while the text grew above it. Closed with the view at the newest content (opened and closed again without scrolling away),
  // follow it again, as scrolling back to the bottom does; when newer pages aren't loaded yet, that bottom isn't the newest content.
  const onFoldToggle = useCallback((opened: boolean) => {
    const el = container.current
    if (!el) return
    pendingRestore.current = null
    held.current = null
    if (!opened && el.scrollHeight - el.scrollTop - el.clientHeight < 80) {
      if (hasNewer) return
      stickToBottom.current = true
      setScrolledUp(false)
      setHasNewBelow(false)
      if (targetRunId === null) setChatScrollTop(agent.id, null)
      return
    }
    stickToBottom.current = false
    if (content.current) place.current = readingPlace(el, content.current)
    setScrolledUp(true)
    if (targetRunId === null) setChatScrollTop(agent.id, el.scrollTop)
  }, [agent.id, targetRunId, hasNewer])

  // Seen: after the scroll above, so the newest reply is where the person sees it.
  const newest = turns.at(-1)
  const ended = newest && !hasNewer && !imported(newest) && (newest.run.status === 'completed' || newest.run.status === 'failed' || newest.run.status === 'interrupted')
  useMarkSeen(agent.id, ended ? newest.run.id : null, container, scrolledUp)

  const placed = placeInserts(turns, inserts, hasOlder, hasNewer)
  const firstNumber = turnsBefore === undefined ? null : turnsBefore + 1

  const loadOlder = () => {
    const el = container.current
    if (!el || !hasOlder || loadingOlder || refreshing) return
    olderFrom.current = el.scrollHeight
    onLoadOlder()
  }

  const loadNewer = () => {
    if (!hasNewer || loadingNewer || refreshing) return
    onLoadNewer?.()
  }

  const onScroll = () => {
    const el = container.current
    if (!el) return
    // Less text to scroll after a change of width moves the position by itself, and this event comes before the observer's. The same
    // when long messages fold a moment later.
    if ((el.clientWidth !== shownWidth.current || (held.current && el.scrollHeight !== keptHeight.current)) && keepPlace()) return
    // The event of a position set by keepPlace: the person has not moved.
    const kept = keptTop.current !== null && Math.abs(el.scrollTop - keptTop.current) < 1
    keptTop.current = null
    if (kept) return
    held.current = null
    const jumped = rulerJump.current !== null && el.scrollTop === rulerJump.current
    rulerJump.current = null
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    if (nearBottom && hasNewer) {
      if (!jumped) loadNewer()
    } else if (nearBottom) {
      stickToBottom.current = true
      setScrolledUp(false)
      setHasNewBelow(false)
      if (targetRunId === null) setChatScrollTop(agent.id, null)
    } else if (el.scrollTop < lastScrollTop.current) {
      stickToBottom.current = false
      setScrolledUp(true)
      if (targetRunId === null) setChatScrollTop(agent.id, el.scrollTop)
    } else if (!stickToBottom.current && targetRunId === null) {
      setChatScrollTop(agent.id, el.scrollTop)
    }
    lastScrollTop.current = el.scrollTop
    place.current = !stickToBottom.current && content.current ? readingPlace(el, content.current) : null
    if (el.scrollTop < 80 && !jumped) loadOlder()
  }

  const jumpTo = (runId: string) => {
    const el = container.current
    const target = Array.from(content.current?.children ?? []).find((child) => child instanceof HTMLElement && child.dataset.runId === runId)
    if (!el || !target) return
    pendingRestore.current = null
    held.current = null
    stickToBottom.current = false
    scrollTo(el, el.scrollTop + target.getBoundingClientRect().top - el.getBoundingClientRect().top - 24, lastScrollTop)
    rulerJump.current = lastScrollTop.current
    setScrolledUp(true)
    if (targetRunId === null) setChatScrollTop(agent.id, lastScrollTop.current)
  }

  const jumpToBottom = () => {
    const el = container.current
    if (!el) return
    pendingRestore.current = null
    held.current = null
    stickToBottom.current = true
    scrollTo(el, el.scrollHeight, lastScrollTop)
    setScrolledUp(false)
    setHasNewBelow(false)
    if (targetRunId === null) setChatScrollTop(agent.id, null)
  }

  return (
    // Centered 960px conversation stream. The floating PrecisionRuler on the right edge takes no width beside the column; where the
    // conversation is too narrow for that (a page open beside it), the column leaves room for the ticks.
    <div className="@container relative flex h-full min-h-0 flex-1 flex-col">
      <div
        ref={container}
        onScroll={onScroll}
        className={cn(
          'relative h-full min-w-0 flex-1 overflow-y-auto',
          turns.length > 1 && 'nav:no-scrollbar',
        )}
        role="log"
        aria-label={t.chat.messagesLabel}
      >
        <div
          ref={content}
          data-message-column
          className={cn(
            'mx-auto flex w-full max-w-[960px] min-w-0 flex-col gap-5 px-4 pt-4 pb-6 sm:px-6',
            turns.length > 1 && 'nav:pr-10 nav:@[992px]:pr-6',
          )}
        >
          {loadingOlder && <p className="text-center text-[13.5px] font-bold text-ink-500">{t.chat.loadingOlder}</p>}
          {hasOlder && !loadingOlder && (
            <Button variant="ghost" size="sm" className="self-center" disabled={refreshing} onClick={loadOlder}>
              {t.chat.loadOlder}
            </Button>
          )}
          {turns.length === 0 && !hasQueued && placed.size === 0 && <p className="text-center text-[15px] text-ink-500">{t.chat.noMessages}</p>}
          {placed.get(-1)?.map((item) => <Insert key={item.key}>{item.node}</Insert>)}
          {turns.map((turn, index) => {
            const lit = tint?.runId === turn.run.id ? tint : null
            const turnNumber = firstNumber === null ? null : firstNumber + index
            return (
              <Fragment key={turn.key}>
                {/* The turns copied from the terminal conversation come first, under their own divider; the Agent's own follow. */}
                {imported(turn) && (index === 0 ? !hasOlder : !imported(turns[index - 1])) && <CutLine icon={HistoryIcon} label={t.importing.history.divider} />}
                {index > 0 && imported(turns[index - 1]) && !imported(turn) && <CutLine icon={ArrowDownIcon} label={t.importing.history.continued} />}
                {index > 0 && turns[index - 1].sessionEpoch !== turn.sessionEpoch && !imported(turns[index - 1]) && <CutLine icon={ScissorsIcon} label={t.chat.sessionDivider} />}
                {index > 0 && interruptedBy(turns[index - 1], turn) && <CutLine icon={ZapIcon} label={t.chat.interruptDivider} />}
                <TurnChange previous={turns[index - 1]} turn={turn} />
                {/* One conversation turn: user message and agent reply stacked cleanly inside the centered 960px column. */}
                {/* A located turn is tinted at once for a few seconds, then fades; its padding is taken from the gap around it, so nothing
                    moves when the tint goes. */}
                <div
                  data-run-id={turn.run.id}
                  data-turn=""
                  data-located={lit?.on || undefined}
                  className={cn('flex min-w-0 flex-col gap-3.5', lit && '-m-3 rounded-panel p-3', lit?.on ? 'bg-tint-yellow' : lit && 'transition-colors duration-700')}
                >
                  {lit?.on && <span className="sr-only">{t.timeline.locate.target}</span>}
                  {turn.user &&
                    (turn.user.origin === 'background' ? (
                      <BackgroundFollowUp message={turn.user} run={turn.run} agent={agent} turns={turns} />
                    ) : (turn.user.origin === 'inbox_reminder' || turn.user.origin === 'sleep_wake') ? (
                      <FoldToggleContext value={onFoldToggle}>
                        <PlatformReminder agent={agent} message={turn.user} run={turn.run} slept={sleptBefore(turns[index - 1], turn)} />
                      </FoldToggleContext>
                    ) : (
                      <FoldToggleContext value={onFoldToggle}>
                        <UserBubble message={turn.user} run={turn.run} />
                      </FoldToggleContext>
                    ))}
                  <div className="min-w-0 w-full">
                    <LocatedTaskContext value={taskMark?.runId === turn.run.id ? taskMark.taskId : null}>
                      <ReplyBubble
                        turn={turn}
                        agent={agent}
                        openRecord={locate?.openRecord === true && locate.runId === turn.run.id}
                        turnNumber={turnNumber}
                        folder={folder}
                        requests={permissionRequests.filter((request) => request.runId === turn.run.id)}
                      />
                    </LocatedTaskContext>
                  </div>
                </div>
                {placed.get(index)?.map((item) => <Insert key={item.key}>{item.node}</Insert>)}
              </Fragment>
            )
          })}
          {loadingNewer && <p className="text-center text-[12.5px] font-bold text-ink-500">{t.timeline.locate.loadingNewer}</p>}
          {hasNewer && !loadingNewer && (
            <Button variant="ghost" size="sm" className="self-center" disabled={refreshing} onClick={loadNewer}>
              {t.timeline.locate.loadNewer}
            </Button>
          )}
        </div>
      </div>
      {scrolledUp && turns.length > 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-4">
          <button
            type="button"
            data-jump-bottom
            onClick={jumpToBottom}
            className={cn(
              'pointer-events-auto inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-[12.5px] font-semibold shadow-floating outline-none focus-visible:shadow-focus phone:size-10 phone:justify-center phone:px-0',
              hasNewBelow
                ? 'border-transparent bg-cta-bg text-cta-fg hover:bg-cta-hover'
                : 'border-hairline-strong bg-surface-elevated text-ink hover:bg-surface-hover',
            )}
          >
            <ArrowDownIcon aria-hidden="true" className="size-3.5 shrink-0 phone:size-5" strokeWidth={2.5} />
            <span className="phone:sr-only">{hasNewBelow ? t.chat.newOutput : t.chat.backToLatest}</span>
          </button>
        </div>
      )}
      <MessageRuler
        turns={turns.map((turn) => ({ key: turn.run.id, label: turnPreview(turn) }))}
        visible={visibleTurns}
        onJump={jumpTo}
        onJumpBottom={jumpToBottom}
        firstNumber={firstNumber}
        total={firstNumber === null ? null : (turnsTotal ?? null)}
      />
    </div>
  )
}
