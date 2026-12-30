import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowUpIcon, InfoIcon, PlugIcon } from 'lucide-react'
import { api, ApiError, call, type Schemas } from '@/api/client'
import { consoleKeys, markMessageRead, useConsoleThread } from '@/api/console-inbox'
import { useReplyInbox } from '@/api/inbox'
import { taskNodePermissionKeys, useTaskNodePermissionRequests } from '@/api/permissions'
import { keys, useAgentStatus } from '@/api/queries'
import { nodeCapabilityQuery, useNodeMessageCapability } from '@/api/task-node-capability'
import { AgentAvatar } from '@/components/AgentAvatar'
import { AskTile } from '@/components/AskMarks'
import { ErrorAlert } from '@/components/ErrorAlert'
import { NavIcon } from '@/components/NavIcon'
import { Button } from '@/components/ui/button'
import { useInboxMessageReplyFolder } from '@/features/chat/use-reply-folder'
import { isOneLine } from '@/features/console-inbox/question-words'
import { QuestionOptions, QuestionText } from '@/features/console-inbox/QuestionAsk'
import { useQuestionAsk } from '@/features/console-inbox/useQuestionAsk'
import { DrawingLinksContext, type DrawingLinks } from '@/features/drawings/links'
import { OpenFileContext, useOpenFile, type OpenFile } from '@/features/file-panel/open-file'
import { usePanelView } from '@/features/file-panel/panel-view'
import { InboxNotice } from '@/features/inbox/InboxNotice'
import { ApprovalButtons, ApprovalDetail, askButtonClass, askChoiceClass } from '@/features/permissions/ApprovalAsk'
import { immediateQuestion } from '@/features/permissions/runtime-question'
import { RuntimeQuestionFields } from '@/features/permissions/RuntimeQuestionCard'
import { approvalTitle } from '@/features/permissions/approval-words'
import { usePermissionAnswer } from '@/features/permissions/usePermissionAnswer'
import { t } from '@/i18n'
import { toastStore } from '@/lib/toast'
import { useNow } from '@/lib/use-now'
import type { ReplyState } from './use-waiting'
import { placeOf, type WaitingThing } from './waiting'

const text = t.leftSide.ask

type Project = Schemas['Project']
type Task = Pick<Schemas['TaskSummary'], 'number' | 'title'>

const editable = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'))

// A picture of the card seen large stands over it: a click there, or Escape, is for the picture and leaves the card open.
const PICTURE = '[data-slot="dialog-content"], [data-slot="dialog-overlay"]'

interface CardProps {
  thing: WaitingThing
  task: Task | undefined
  draft: string
  onDraft: (value: string) => void
  // It is answered (here, or elsewhere first, which `said` says in words).
  onSettled: (said?: string) => void
  // An answer is on its way: the card stays even when the list already dropped the thing.
  onSending: (sending: boolean) => void
  // Null when there is no place to open.
  onOpen: (() => void) | null
  titleId: string
}

// Who wrote or asks: the Agent's face; else a quiet mark of what it is, and for a question the question mark.
function Face({ thing }: { thing: WaitingThing }) {
  if (thing.agentId) return <AgentAvatar id={thing.agentId} size="md" mood={thing.kind === 'message' ? 'idle' : 'wait'} />
  if (thing.kind !== 'message') return <AskTile approval={thing.kind === 'approval'} />
  const { kind } = thing.item.message.from
  return (
    <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-surface-subtle text-ink-500">
      {kind === 'external' ? <NavIcon name="identities" className="size-4 [stroke-width:1.75]" /> : kind === 'plugin' ? <PlugIcon className="size-4" strokeWidth={1.75} /> : <InfoIcon className="size-4" strokeWidth={1.75} />}
    </span>
  )
}

function CardHead({ thing, title, sub, titleId }: { thing: WaitingThing; title: string; sub: string; titleId: string }) {
  const now = useNow(30_000)
  return (
    <div className="flex min-w-0 shrink-0 items-start gap-3">
      <Face thing={thing} />
      <div className={`min-w-0 flex-1 ${sub ? '' : 'self-center'}`}>
        <h2 id={titleId} className="text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">
          {title}
        </h2>
        {sub && (
          <p title={sub} className="truncate text-[12px] leading-4 text-ink-500">
            {sub}
          </p>
        )}
      </div>
      <time dateTime={thing.at} className="shrink-0 text-[12px] leading-5 text-ink-500 tabular-nums">
        {text.ago(Math.max(0, now - Date.parse(thing.at)))}
      </time>
    </div>
  )
}

// The field at the bottom: one line that sends on Enter; the button comes with the first letter.
function WriteField({ label, value, disabled, hint, onChange, onSend }: { label: string; value: string; disabled: boolean; hint?: string; onChange: (value: string) => void; onSend: () => void }) {
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (value.trim() && !disabled) onSend()
  }
  return (
    <form onSubmit={submit} className="mt-2 grid shrink-0 gap-2">
      <div className="relative">
        <input
          type="text"
          aria-label={label}
          placeholder={label}
          value={value}
          readOnly={disabled}
          maxLength={4000}
          onChange={(event) => onChange(event.target.value)}
          className="h-8 w-full rounded-[8px] bg-surface-raised pr-9 pl-3 text-[13px] leading-5 text-ink outline-none placeholder:text-ink-500 focus-visible:shadow-focus"
        />
        {value.trim() && (
          <button
            type="submit"
            aria-label={text.send}
            title={text.send}
            disabled={disabled}
            className="absolute top-1 right-1 grid size-6 cursor-pointer place-items-center rounded-full bg-cta-bg text-cta-fg outline-none hover:bg-cta-hover focus-visible:shadow-focus disabled:opacity-40"
          >
            <ArrowUpIcon aria-hidden="true" className="size-3.5" strokeWidth={2.4} />
          </button>
        )}
      </div>
      {hint && value.trim() && <p className="px-3 text-[12px] leading-4 text-ink-500">{hint}</p>}
    </form>
  )
}

const OpenButton = ({ task, onOpen, inset }: { inset?: boolean; task: boolean; onOpen: CardProps['onOpen'] }) =>
  onOpen && (
    <Button type="button" size="sm" variant="ghost" onClick={onOpen} className={`${askButtonClass} ml-auto px-2 ${inset ? '' : '-mr-2'}`}>
      {task ? text.openTask : text.openChat}
    </Button>
  )

const subOf = (thing: WaitingThing, task: Task | undefined) => (task ? text.inTask(thing.who, task.number, task.title) : thing.who)

// The words that take the place of what could not be read (yet).
function CardNote({ thing, task, titleId, onOpen, children }: Pick<CardProps, 'thing' | 'task' | 'titleId' | 'onOpen'> & { children: ReactNode }) {
  return (
    <>
      <CardHead thing={thing} title={thing.title} sub={subOf(thing, task)} titleId={titleId} />
      <div className="mt-3 text-[13px] leading-5 text-ink-700">{children}</div>
      <div className="mt-4 flex gap-2">
        <OpenButton task={thing.item.message.task !== null} onOpen={onOpen} />
      </div>
    </>
  )
}

function ApprovalCard(props: CardProps) {
  const { message } = props.thing.item
  return message.task?.nodeRunId ? <TaskApproval {...props} taskId={message.task.taskId} nodeRunId={message.task.nodeRunId} /> : <AgentApproval {...props} agentId={props.thing.agentId ?? ''} />
}

function AgentApproval({ agentId, ...props }: CardProps & { agentId: string }) {
  const status = useAgentStatus(agentId)
  return <FoundApproval {...props} requests={status.data?.permissionRequests} error={status.error} fetching={status.isFetching} queryKey={keys.agentStatus(agentId)} />
}

function TaskApproval({ taskId, nodeRunId, ...props }: CardProps & { taskId: string; nodeRunId: string }) {
  const requests = useTaskNodePermissionRequests(taskId, nodeRunId, true)
  return <FoundApproval {...props} requests={requests.data?.requests} error={requests.error} fetching={requests.isFetching} queryKey={taskNodePermissionKeys.node(taskId, nodeRunId)} />
}

// The request the question asks about, out of the waiting requests of its Agent or step; read once more when what is known is older.
function FoundApproval({ requests, error, fetching, queryKey, ...props }: CardProps & { requests: Schemas['PermissionRequest'][] | undefined; error: unknown; fetching: boolean; queryKey: readonly unknown[] }) {
  const client = useQueryClient()
  const id = props.thing.item.message.question?.permissionRequestId
  const found = requests?.find((request) => request.id === id)
  // Once found it stays on the card: the answer's own event drops it from the list first.
  const [request, setRequest] = useState(found)
  if (found && !request) setRequest(found)
  const [asked, setAsked] = useState(false)
  const missing = requests !== undefined && !request
  const asking = useRef(false)
  useEffect(() => {
    if (!missing || asking.current) return
    asking.current = true
    void client.invalidateQueries({ queryKey }).finally(() => setAsked(true))
  }, [missing, client, queryKey])
  if (request?.kind === 'question') return <RuntimeQuestionWaitingCard {...props} request={request} />
  if (request) return <RequestCard {...props} request={request} />
  return <CardNote {...props}>{error ? <ErrorAlert error={error} /> : missing && asked && !fetching ? text.gone : text.loading}</CardNote>
}

function RuntimeQuestionWaitingCard({ thing, task, draft, onDraft, onSettled, onSending, onOpen, titleId, request }: CardProps & { request: Schemas['PermissionRequest'] }) {
  const answer = usePermissionAnswer(request)
  const { sending, done, elsewhere } = answer
  const single = immediateQuestion(request)
  useEffect(() => onSending(sending !== null), [sending, onSending])
  useEffect(() => {
    if (done) onSettled(elsewhere ? text.elsewhereAs(t.permissions.question.states[elsewhere.state]) : undefined)
  }, [done, elsewhere, onSettled])
  useEffect(() => {
    if (!single) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.defaultPrevented || editable(event.target) || editable(document.activeElement)) return
      const option = /^[1-9]$/.test(event.key) ? single.options[Number(event.key) - 1] : undefined
      if (!option) return
      event.preventDefault()
      void answer.answer('approve', [{ id: single.id, selected: [option.id] }])
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [single, answer])
  return (
    <>
      <CardHead thing={thing} title={single?.question ?? request.title} sub={subOf(thing, task)} titleId={titleId} />
      <RuntimeQuestionFields request={request} answer={answer} layout="waiting">
        <OpenButton inset task={thing.item.message.task !== null} onOpen={onOpen} />
      </RuntimeQuestionFields>
      {single?.allowOther && <WriteField label={single.options.length ? text.write : text.writeOnly} value={draft} disabled={sending !== null} onChange={onDraft} onSend={() => void answer.answer('approve', [{ id: single.id, other: draft.trim() }])} />}
    </>
  )
}

const states = t.permissions.request.states

function RequestCard({ thing, task, draft, onDraft, onSettled, onSending, onOpen, titleId, request }: CardProps & { request: Schemas['PermissionRequest'] }) {
  const answer = usePermissionAnswer(request)
  const { sending, done, elsewhere } = answer
  const told = t.permissions.request.reasonTold[request.runtime] !== undefined || request.manage !== null
  useEffect(() => onSending(sending !== null), [sending, onSending])
  useEffect(() => {
    if (done) onSettled(elsewhere ? text.elsewhereAs(states[elsewhere.state]) : undefined)
  }, [done, elsewhere, onSettled])
  return (
    <>
      <CardHead thing={thing} title={approvalTitle(request, thing.who)} sub={subOf(thing, task)} titleId={titleId} />
      <ApprovalDetail request={request} className="mt-3 min-h-0 flex-1" />
      <div className="mt-4 flex shrink-0 flex-wrap gap-2">
        <ApprovalButtons request={request} answer={answer} reason={draft} />
        <OpenButton task={thing.item.message.task !== null} onOpen={onOpen} />
      </div>
      <WriteField label={told ? text.rejectWith : text.rejectNoted} value={draft} disabled={sending !== null} hint={told ? text.boxHint : undefined} onChange={onDraft} onSend={() => void answer.answer('reject', draft.trim())} />
      {answer.error != null && <ErrorAlert error={answer.error} className="mt-2 shrink-0" />}
    </>
  )
}

// What was written, in full, for the cards that show it; reading it here marks nothing read.
function FullText({ children, ...props }: Pick<CardProps, 'thing' | 'task' | 'titleId' | 'onOpen'> & { children: (message: Schemas['InboxMessage']) => ReactNode }) {
  const summary = props.thing.item.message
  const thread = useConsoleThread(summary.threadId)
  const message = thread.data?.messages.find(({ id }) => id === summary.id)
  if (message) return children(message)
  return <CardNote {...props}>{thread.error ? <ErrorAlert error={thread.error} /> : thread.isPending ? text.loading : text.gone}</CardNote>
}

function OpenQuestion({ thing, task, draft, onDraft, onSettled, onSending, onOpen, titleId, message }: CardProps & { message: Schemas['InboxMessage'] }) {
  const { sending, error, answer } = useQuestionAsk(message)
  const folder = useInboxMessageReplyFolder(message)
  const options = useMemo(() => message.question?.options ?? [], [message])
  useEffect(() => onSending(sending !== null), [sending, onSending])
  const send = (input: { optionId?: string; text?: string }) =>
    void answer(input).then((result) => {
      if (result === 'answered') onSettled()
      if (result === 'closed') onSettled(text.elsewhere)
    })
  // Number keys pick an option, unless a text field has the focus.
  const pick = useRef(send)
  useEffect(() => {
    pick.current = send
  })
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.defaultPrevented || editable(event.target) || editable(document.activeElement)) return
      const option = /^[1-9]$/.test(event.key) ? options[Number(event.key) - 1] : undefined
      if (!option) return
      event.preventDefault()
      pick.current({ optionId: option.id })
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [options])
  const short = isOneLine(message)
  return (
    <>
      <CardHead thing={thing} title={short ? message.text.trim() : t.shell.phone.question.asks(thing.who)} sub={subOf(thing, task)} titleId={titleId} />
      {!short && <QuestionText message={message} folder={folder} className="mt-3 min-h-0 flex-1" />}
      <div className="mt-4 flex shrink-0 flex-wrap gap-2">
        <QuestionOptions options={options} sending={sending} numbered onChoose={(optionId) => send({ optionId })} />
        <OpenButton task={message.task !== null} onOpen={onOpen} />
      </div>
      <WriteField label={options.length > 0 ? text.write : text.writeOnly} value={draft} disabled={sending !== null} onChange={onDraft} onSend={() => send({ text: draft })} />
      {error && <ErrorAlert error={error} className="mt-2 shrink-0" />}
    </>
  )
}

// Whether an answer to a message can arrive: an Agent's conversation, an outside identity or a plugin always takes one, a step only while
// it is the one its task is at. The platform takes none.
function useCanWriteBack({ from, task }: Schemas['InboxMessage']): boolean {
  const step = useNodeMessageCapability(task?.taskId ?? '', task?.nodeRunId ?? '', task?.nodeRunId != null)
  if (task) return step.data?.canSend === true
  return !from.deleted && from.kind !== 'platform' && from.kind !== 'console'
}

// What the server answers when the step took no message any more.
const stepClosed = (error: unknown) => error instanceof ApiError && error.code === 'task_conflict'

interface MessageProps extends CardProps {
  // Whether it is still unread, as far as this window knows.
  listed: boolean
  reply: ReplyState
  onReply: (state: ReplyState) => void
}

// A message that asks nothing: all of it, “Got it”, and a line to write back. It stays unread until one of the two is used, or until it
// was seen where it stands.
function OpenMessage({ thing, task, draft, onDraft, onSettled, onOpen, titleId, message, listed, reply, onReply }: MessageProps & { message: Schemas['InboxMessage'] }) {
  const client = useQueryClient()
  const { mutateAsync: send } = useReplyInbox()
  const folder = useInboxMessageReplyFolder(message)
  const can = useCanWriteBack(message)
  // The field does not go away under the hands of someone who types.
  const [could, setCould] = useState(can)
  if (can && !could) setCould(true)
  const [error, setError] = useState<unknown>(null)
  const [refused, setRefused] = useState(false)
  const [marking, setMarking] = useState(false)
  const busy = useRef(false)

  const read = async () => {
    // Read elsewhere meanwhile: there is nothing left to do but close.
    if (listed) {
      setMarking(true)
      setError(null)
      try {
        await markMessageRead(client, message.id)
      } catch (cause) {
        setError(cause)
        return
      } finally {
        setMarking(false)
      }
    }
    onSettled()
  }

  const writeBack = async () => {
    if (busy.current || reply) return
    busy.current = true
    onReply('sending')
    setError(null)
    setRefused(false)
    try {
      const step = message.task
      // Asked once more: to a step that has ended the server would still take it, but nobody there goes on with the work.
      if (step?.nodeRunId && !(await client.fetchQuery({ ...nodeCapabilityQuery(step.taskId, step.nodeRunId), staleTime: 0 })).canSend) {
        onReply(null)
        setRefused(true)
        return
      }
      await send({ messageId: message.id, text: draft, ...(message.from.kind === 'agent' ? { whenBusy: 'queue' as const } : {}) })
    } catch (cause) {
      onReply(null)
      if (message.task && stepClosed(cause)) setRefused(true)
      else setError(cause)
      return
    } finally {
      busy.current = false
    }
    onReply('sent')
    // Not marked read: the card says that the answer is sent, and “Got it” does the rest.
    await markMessageRead(client, message.id).then(() => onSettled(), () => {})
  }

  const short = isOneLine(message) && !message.notice
  // The title already names who wrote.
  const inTask = task ? `#${task.number} ${task.title}` : ''
  return (
    <>
      <CardHead thing={thing} title={short ? message.text.trim() : text.wrote(thing.who)} sub={short ? subOf(thing, task) : inTask} titleId={titleId} />
      {!short && (
        <QuestionText message={message} folder={folder} className="mt-3 min-h-0 flex-1">
          {message.notice && <InboxNotice notice={message.notice} />}
        </QuestionText>
      )}
      <div className="mt-4 flex shrink-0 flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" disabled={marking || reply === 'sending'} onClick={() => void read()} className={`${askButtonClass} ${askChoiceClass} border-0`}>
          {text.gotIt}
        </Button>
        <OpenButton task={message.task !== null} onOpen={onOpen} />
      </div>
      {reply === 'sent' ? (
        <p role="status" className="mt-2 line-clamp-3 shrink-0 px-3 text-[12px] leading-4 [overflow-wrap:anywhere] text-ink-700">
          {text.sent(draft.trim())}
        </p>
      ) : (
        (could || draft.trim()) && <WriteField label={text.writeBack} value={draft} disabled={reply === 'sending'} onChange={onDraft} onSend={() => void writeBack()} />
      )}
      {refused && (
        <p role="alert" className="mt-2 shrink-0 px-3 text-[12px] leading-4 text-red-text">
          {text.stepClosed}
        </p>
      )}
      {error != null && <ErrorAlert error={error} className="mt-2 shrink-0" />}
    </>
  )
}

// The card beside the left side that answers one waiting thing on the spot; the page behind stays. The focus goes to the card itself,
// never to a button, so Enter or Space pressed by accident answers nothing. Escape or a click outside closes it; what was typed is kept
// for the next time.
export function WaitingCard({
  thing,
  listed,
  task,
  projects,
  left,
  mainWidth,
  draft,
  onDraft,
  reply,
  onReply,
  onClose,
}: {
  // The thing the card was opened for, as it was last listed.
  thing: WaitingThing
  // Whether it still waits.
  listed: boolean
  task: Task | undefined
  projects: Project[]
  // Where the left side ends.
  left: number
  // The room of the page and the panel beside it.
  mainWidth: number
  draft: string
  onDraft: (value: string) => void
  // How far an answer to a message is.
  reply: ReplyState
  onReply: (state: ReplyState) => void
  onClose: () => void
}) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const titleId = useId()
  const card = useRef<HTMLDivElement>(null)
  const [sending, setSending] = useState(false)
  const settled = useRef(false)

  // The focus comes to the card, and goes back to where it was when the card closes with the focus still in it.
  useLayoutEffect(() => {
    const before = document.activeElement
    const node = card.current
    node?.focus({ preventScroll: true })
    return () => {
      const now = document.activeElement
      if ((now === document.body || now === null || node?.contains(now)) && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [])

  // Once this card is gone it closes nothing: another one may be open by then.
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })
  useEffect(() => () => void (close.current = () => {}), [])
  const [settle] = useState(() => (said?: string) => {
    if (settled.current) return
    settled.current = true
    // The row goes at once; the server's list follows.
    client.setQueryData<Schemas['InboxPending']>(consoleKeys.pending, (list) => {
      const left = (items: Schemas['InboxPendingItem'][]) => items.filter(({ message }) => message.id !== thing.id)
      return list && { ...list, questions: left(list.questions), unread: left(list.unread) }
    })
    void client.invalidateQueries({ queryKey: consoleKeys.pending })
    if (said) toastStore.show(said)
    onDraft('')
    close.current()
  })

  // Answered in another window, on a phone or by the Agent's own end while the card is open: it closes and says so.
  // A message read elsewhere leaves its card open: the person is in the middle of reading it.
  const message = thing.kind === 'message'
  useEffect(() => {
    if (message || listed || sending || settled.current) return
    settled.current = true
    close.current()
    const { threadId, id } = thing.item.message
    call(api.GET('/inbox/threads/{threadId}', { params: { path: { threadId } } }))
      .then(({ messages }) => {
        const answered = messages.find((message) => message.id === id)?.question?.answer
        toastStore.show(answered ? (answered.optionLabel ? text.elsewhereAs(answered.optionLabel) : text.elsewhere) : text.gone)
      })
      .catch(() => toastStore.show(text.gone))
  }, [message, listed, sending, thing])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || card.current?.contains(event.target)) return
      // A click on another row opens that one instead.
      if (event.target.closest('[data-waiting-row], [data-toasts]') || event.target.closest(PICTURE)) return
      close.current()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || document.querySelector(PICTURE)) return
      event.preventDefault()
      event.stopPropagation()
      close.current()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [])

  // Where a file or a drawing opens over the page, not beside it, the card would lie on it: it closes.
  const openInPanel = useOpenFile()
  const drawings = useContext(DrawingLinksContext)
  const filesCoverPage = usePanelView(mainWidth, false).layout !== 'docked'
  const openFile = useMemo<OpenFile | null>(
    () =>
      openInPanel && ((file) => {
        openInPanel(file)
        if (filesCoverPage) close.current()
      }),
    [openInPanel, filesCoverPage],
  )
  const drawingLinks = useMemo<DrawingLinks | null>(
    () =>
      drawings && {
        ...drawings,
        open: (id) => {
          drawings.open(id)
          if (filesCoverPage) close.current()
        },
      },
    [drawings, filesCoverPage],
  )

  const place = placeOf(thing.item, projects)
  const props: CardProps = {
    thing,
    task,
    draft,
    onDraft,
    onSettled: settle,
    onSending: setSending,
    onOpen:
      place === null
        ? null
        : () => {
            onClose()
            void navigate(place)
          },
    titleId,
  }
  return createPortal(
    <div
      ref={card}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      // A link to a page of the console opened it behind the card.
      onClick={(event) => {
        if (event.defaultPrevented && event.target instanceof Element && event.target.closest('[data-md-console-link]')) onClose()
      }}
      data-waiting-card={thing.id}
      style={{ left: `min(${left + 8}px, calc(100vw - min(400px, 100vw - 16px) - 8px))` }}
      className="window-no-drag fixed top-28 z-30 flex max-h-[calc(100dvh-128px)] w-[min(400px,calc(100vw-16px))] flex-col rounded-[16px] bg-surface-float p-4 text-ink shadow-dialog outline-none"
    >
      <OpenFileContext.Provider value={openFile}>
        <DrawingLinksContext value={drawingLinks}>
          {thing.item.message.question?.kind === 'permission' ? (
            <ApprovalCard {...props} />
          ) : (
            <FullText {...props}>{(full) => (message ? <OpenMessage {...props} message={full} listed={listed} reply={reply} onReply={onReply} /> : <OpenQuestion {...props} message={full} />)}</FullText>
          )}
        </DrawingLinksContext>
      </OpenFileContext.Provider>
    </div>,
    document.body,
  )
}
